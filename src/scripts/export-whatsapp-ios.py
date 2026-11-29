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
import plistlib
import re
import shutil
import sqlite3
from contextlib import closing, contextmanager
from getpass import getpass
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory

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


@contextmanager
def manifest(backup):
    info = plistlib.loads((backup / "Manifest.plist").read_bytes())
    if info["IsEncrypted"]:
        from iphone_backup_decrypt import EncryptedBackup

        reader = EncryptedBackup(
            backup_directory=str(backup), passphrase=getpass("iPhone backup password: ")
        )
        with reader.manifest_db_cursor() as cursor:
            yield cursor, reader
    else:
        with closing(
            sqlite3.connect((backup / "Manifest.db").as_uri() + "?mode=ro", uri=True)
        ) as db:
            yield db.cursor(), None


def file_digest(path):
    hasher = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def manifest_size(metadata):
    if not metadata:
        return None
    archive = plistlib.loads(metadata)
    item = archive["$objects"][archive["$top"]["root"].data]
    return item.get("Size")


def stage_file(backup, reader, row, store, temp):
    file_id, domain, name, metadata = row
    if not re.fullmatch(r"[0-9a-f]{40}", file_id):
        raise ValueError("Invalid iPhone backup manifest file ID.")
    expected_size = manifest_size(metadata)
    if reader and expected_size == 0:
        # Empty regular files can have no per-file encryption key.
        temp.touch()
    elif reader:
        reader.extract_file(
            relative_path=name, domain_like=domain, output_filename=str(temp)
        )
    else:
        source = backup / file_id[:2] / file_id
        if not source.resolve().is_relative_to(backup) or not source.is_file():
            raise ValueError(
                "A selected WhatsApp file is missing from the backup. Finish copying it and retry."
            )
        shutil.copyfile(source, temp)
    digest = file_digest(temp)
    blob = store / "objects" / digest[:2] / digest
    blob.parent.mkdir(parents=True, exist_ok=True)
    size = temp.stat().st_size
    if expected_size is not None and expected_size != size:
        raise ValueError(
            "A WhatsApp file is incomplete. Finish copying the iPhone backup and retry."
        )
    try:
        os.link(temp, blob)
    except FileExistsError:
        if file_digest(blob) != digest:
            os.replace(temp, blob)
    temp.unlink(missing_ok=True)
    return {
        "path": name if domain == DOMAIN else "app/" + name,
        "sha256": digest,
        "size": size,
        "mime": mimetypes.guess_type(name)[0],
    }


def stage(backup, store):
    status = plistlib.loads((backup / "Status.plist").read_bytes())
    if status.get("SnapshotState") != "finished":
        raise ValueError(
            "The iPhone backup is incomplete. Wait for Back Up Now to finish."
        )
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
