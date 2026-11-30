# /// script
# requires-python = ">=3.11"
# dependencies = ["iphone-backup-decrypt==0.11.2"]
# ///
"""Stage a local iPhone backup's WhatsApp chat databases and media in a local object store."""

import argparse
import hashlib
import json
import mimetypes
import os
import re
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory

from iphone_backup import (
    SQLITE_SIDECARS,
    checked_database,
    extract_file,
    file_digest,
    manifest,
)

DOMAIN = "AppDomainGroup-group.net.whatsapp.WhatsApp.shared"
APP_DOMAIN = "AppDomain-net.whatsapp.WhatsApp"
APP_DOCUMENTS = {
    "Documents/StatusMessages.plist",
    "Documents/EvolveAboutList.plist",
    "Documents/EvolveAboutList.json",
    "Documents/blockedcontacts.dat",
}
DATABASES = {
    "ChatStorage.sqlite",
    "ContactsV2.sqlite",
    "CallHistory.sqlite",
    "LID.sqlite",
    "Labels.sqlite",
    "Sticker.sqlite",
    "ExtChatDB/ExtChatDatabase.sqlite",
    "SharableEventsDB/SharableEvents.sqlite",
    "statusDB/Status.sqlite",
    "BackedUpStorageDB/BackedUpStorageDatabase.sqlite",
}


def wanted(domain, path):
    if domain == APP_DOMAIN:
        return path in APP_DOCUMENTS
    parts = PurePosixPath(path).parts
    return (
        re.sub(r"-(wal|shm|journal)$", "", path) in DATABASES
        or path
        in {
            "current_wallpaper.jpg",
            "current_wallpaper_dark.jpg",
            "status.whitelist",
            "status.blacklist",
        }
        or bool(
            parts
            and parts[0].lower() in {"message", "media", "profile", "stickers", "gif"}
        )
    )


def stage_file(backup, reader, row, store, temp):
    _, domain, name, _ = row
    info = extract_file(
        backup,
        reader,
        row,
        temp,
        sqlite_database=domain == DOMAIN and name in DATABASES,
    )
    digest = info["sha256"]
    blob = store / "objects" / digest[:2] / digest
    blob.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.link(temp, blob)
    except FileExistsError:
        if file_digest(blob) != digest:
            os.replace(temp, blob)
    temp.unlink(missing_ok=True)
    return {
        "path": name if domain == DOMAIN else "app/" + name,
        **info,
        "mime": mimetypes.guess_type(name)[0],
    }


def stage(backup, store):
    store.mkdir(mode=0o700, parents=True, exist_ok=True)
    with manifest(backup) as (cursor, reader), TemporaryDirectory(dir=store) as tempdir:
        rows = cursor.execute(
            "SELECT fileID, domain, relativePath, file FROM Files WHERE domain IN (?, ?) AND flags = 1 ORDER BY domain, relativePath",
            (DOMAIN, APP_DOMAIN),
        ).fetchall()
        selected = [row for row in rows if wanted(row[1], row[2])]
        if not any(name == "ChatStorage.sqlite" for _, _, name, _ in selected):
            raise ValueError(
                "This backup has no WhatsApp ChatStorage.sqlite. Check the backup selection or use Export Chat."
            )
        temp = Path(tempdir)
        files = [
            stage_file(backup, reader, row, store, temp / "file") for row in selected
        ]
        by_name = {entry["path"]: entry for entry in files}
        for entry in files:
            if "manifestSize" in entry:
                database = {}
                for suffix in ("", *SQLITE_SIDECARS):
                    part = by_name.get(entry["path"] + suffix)
                    if part:
                        key = part["sha256"]
                        database[suffix] = store / "objects" / key[:2] / key
                with checked_database(database):
                    print(
                        f"Verified SQLite size discrepancy ({entry['manifestSize']} expected, {entry['size']} actual)."
                    )
        receipt = json.dumps(
            {"format": 1, "domain": DOMAIN, "files": files}, ensure_ascii=True
        ).encode()
        catalog = temp / "catalog"
        catalog.write_bytes(receipt)
        snapshots = store / "snapshots"
        snapshots.mkdir(exist_ok=True)
        snapshot = snapshots / (hashlib.sha256(receipt).hexdigest() + ".json")
        try:
            os.link(catalog, snapshot)
        except FileExistsError:
            pass
        os.replace(catalog, store / "snapshot.json")
    print(f"Staged {len(files)} WhatsApp files. Run pnpm ingest:whatsapp.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "backup",
        type=Path,
        help="Completed local iPhone backup folder containing Manifest.db",
    )
    args = parser.parse_args()
    os.umask(0o077)
    stage(
        args.backup.expanduser().resolve(),
        Path(os.environ.get("DATA_DIR", "data")) / "whatsapp" / "ios",
    )
