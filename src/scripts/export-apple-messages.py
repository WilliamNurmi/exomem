"""Take an immutable snapshot of a synced Mac Messages library."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import sqlite3
import tempfile


def readonly(path):
    return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)


def digest(path):
    with path.open("rb") as source:
        checksum = hashlib.sha256()
        for block in iter(lambda: source.read(1024 * 1024), b""):
            checksum.update(block)
        return checksum.hexdigest()


def contact_key(value):
    if "@" in value:
        return value.strip().casefold()
    if re.fullmatch(r"[+()\d\s.\-]+", value):
        return re.sub(r"[^+\d]", "", value)
    return value


def contact_labels(handles, address_book):
    wanted = {contact_key(value) for value in handles}
    matches = {}
    stores = sorted({*address_book.glob("AddressBook*.abcddb"),
                     *address_book.glob("Sources/*/AddressBook*.abcddb")})
    for path in stores:
        with readonly(path) as db:
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            for table, col in [("ZABCDPHONENUMBER", "ZFULLNUMBER"), ("ZABCDEMAILADDRESS", "ZADDRESS")]:
                if not {"ZABCDRECORD", table} <= tables:
                    continue
                for value, first, last, org in db.execute(f"""
                    SELECT h.{col}, p.ZFIRSTNAME, p.ZLASTNAME, p.ZORGANIZATION
                    FROM {table} h JOIN ZABCDRECORD p ON p.Z_PK=h.ZOWNER
                    WHERE h.{col} IS NOT NULL"""):
                    key = contact_key(value)
                    label = " ".join(x for x in (first, last) if x) or org
                    if key in wanted and label:
                        matches.setdefault(key, set()).add(label)
    return {h: next(iter(matches[contact_key(h)])) for h in sorted(handles)
            if len(matches.get(contact_key(h), ())) == 1}


def attachment_path(library, filename):
    parts = Path(filename).parts
    if "Attachments" not in parts and "StickerCache" not in parts:
        return None
    start = next(i for i, part in enumerate(parts) if part in {"Attachments", "StickerCache"})
    relative = Path(*parts[start:])
    if ".." in relative.parts:
        return None
    candidate = (library / relative).resolve()
    if not candidate.is_relative_to(library) or not candidate.is_file():
        return None
    return candidate


def store_attachment(source, store):
    # Hash the bytes actually copied, even if Messages replaces its file during export.
    with tempfile.NamedTemporaryFile(dir=store) as staged, source.open("rb") as reader:
        checksum = hashlib.sha256()
        while block := reader.read(1024 * 1024):
            checksum.update(block)
            staged.write(block)
        staged.flush()
        size = staged.tell()
        if not size:
            return None
        key = checksum.hexdigest()
        target = store / key
        try:
            os.link(staged.name, target)
        except FileExistsError:
            if target.stat().st_size != size or digest(target) != key:
                raise ValueError("An existing attachment object failed checksum verification.")
        return {"sha256": key, "size": size}


def edit_history(db):
    columns = {row[1] for row in db.execute("PRAGMA table_info(message)")}
    if "message_summary_info" not in columns:
        return {}
    histories = {}
    for guid, info in db.execute("SELECT guid,message_summary_info FROM message WHERE message_summary_info IS NOT NULL"):
        if not isinstance(info, bytes) or not info.startswith(b"bplist"):
            continue
        try:
            summary = plistlib.loads(info)
        except (ValueError, plistlib.InvalidFileException):
            continue
        parts = summary.get("ec") if isinstance(summary, dict) else None
        if not isinstance(parts, dict):
            continue
        revisions = []
        for part, entries in parts.items():
            if not isinstance(entries, list):
                continue
            for entry in entries:
                if isinstance(entry, dict) and isinstance(entry.get("t"), bytes):
                    revisions.append({"part": str(part), "seconds": entry.get("d"),
                                      "body": base64.b64encode(entry["t"]).decode("ascii")})
        if revisions:
            histories[guid] = revisions
    return histories


def export(library, store, address_book):
    objects, snapshots = store / "objects", store / "snapshots"
    for directory in (objects, snapshots):
        directory.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=store) as temp:
        work = Path(temp)
        stage = work / "snapshot"
        stage.mkdir()
        database = stage / "chat.db"
        with readonly(library / "chat.db") as live, sqlite3.connect(database) as dest:
            live.backup(dest)
            dest.execute("PRAGMA journal_mode=DELETE").fetchone()
        with readonly(database) as db:
            edits = edit_history(db)
            handles = {row[0] for row in db.execute("SELECT DISTINCT id FROM handle WHERE id IS NOT NULL")}
            filenames = [row[0] for row in db.execute("SELECT DISTINCT filename FROM attachment WHERE filename IS NOT NULL ORDER BY filename")]
        media = {}
        for filename in filenames:
            path = attachment_path(library, filename)
            if path:
                entry = store_attachment(path, objects)
                if entry:
                    media[filename] = entry
        labels = contact_labels(handles, address_book) if address_book else {}
        manifest = {"version": 1, "database": digest(database), "contacts": labels, "media": media, "edits": edits}
        receipt = stage / "manifest.json"
        receipt.write_text(json.dumps(manifest, ensure_ascii=False, sort_keys=True), encoding="utf-8")
        key = digest(receipt)
        archived = snapshots / key
        try:
            stage.rename(archived)
        except OSError:
            if not archived.is_dir() or digest(archived / "manifest.json") != key or digest(archived / "chat.db") != manifest["database"]:
                raise
        pointer = work / "latest"
        pointer.write_text(key + "\n")
        os.replace(pointer, store / "latest")
    print("Apple Messages snapshot ready.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--library", type=Path, help="Messages library containing chat.db and Attachments")
    parser.add_argument("--output", type=Path, default=Path(os.environ.get("DATA_DIR", "data")) / "apple-messages")
    args = parser.parse_args()
    os.umask(0o077)
    default_library = Path.home() / "Library/Messages"
    contacts = Path.home() / "Library/Application Support/AddressBook" if args.library is None else None
    export((args.library or default_library).resolve(), args.output.resolve(), contacts)
