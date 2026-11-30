"""Read selected files from a completed Apple mobile backup, preserving the originals."""

import hashlib
import plistlib
import re
import shutil
import sqlite3
from contextlib import closing, contextmanager
from getpass import getpass
from pathlib import Path
from tempfile import TemporaryDirectory


@contextmanager
def manifest(backup):
    status = plistlib.loads((backup / "Status.plist").read_bytes())
    if status.get("SnapshotState") != "finished":
        raise ValueError(
            "The iPhone backup is incomplete. Wait for Back Up Now to finish."
        )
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


def file_digest(path, algorithm="sha256"):
    with path.open("rb") as file:
        hasher = hashlib.new(algorithm)
        for block in iter(lambda: file.read(1024 * 1024), b""):
            hasher.update(block)
    return hasher.hexdigest()


def file_metadata(blob):
    if not blob:
        return {}
    archive = plistlib.loads(blob)
    objects = archive["$objects"]
    item = objects[archive["$top"]["root"].data]
    digest = item.get("Digest")
    if isinstance(digest, plistlib.UID):
        digest = objects[digest.data]
    if isinstance(digest, dict):
        digest = digest.get("NS.data")
    return {"size": item.get("Size"), "digest": digest}


def extract_file(backup, reader, row, target, *, sqlite_database=False):
    """A receipt with manifestSize requires a checked_database read before publication."""
    file_id, domain, name, blob = row
    if not re.fullmatch(r"[0-9a-f]{40}", file_id):
        raise ValueError("Invalid iPhone backup manifest file ID.")
    metadata = file_metadata(blob)
    expected = metadata.get("size")
    if reader and expected == 0 and not sqlite_database:
        target.touch(exist_ok=False)
    elif reader:
        reader.extract_file(
            relative_path=name, domain_like=domain, output_filename=str(target)
        )
    else:
        source = backup / file_id[:2] / file_id
        if not source.resolve().is_relative_to(backup) or not source.is_file():
            raise ValueError(
                "A selected file is missing from the iPhone backup. Check the backup or copy."
            )
        shutil.copyfile(source, target)

    size = target.stat().st_size
    checksum = file_digest(target)
    receipt = {"size": size, "sha256": checksum}
    if expected is None or size == expected:
        return receipt
    if not sqlite_database:
        raise ValueError(
            f"Backup file size differs from manifest ({size} bytes, expected {expected})."
        )
    digest = metadata.get("digest")
    if digest is not None:
        algorithm = (
            {20: "sha1", 32: "sha256"}.get(len(digest))
            if isinstance(digest, bytes)
            else None
        )
        if not algorithm or file_digest(target, algorithm) != digest.hex():
            raise ValueError("SQLite file failed backup manifest digest verification.")
    return {**receipt, "manifestSize": expected}


SQLITE_SIDECARS = ("-wal", "-shm", "-journal")


@contextmanager
def checked_database(files):
    """Validate a disposable copy with its sidecars. SQLite may rewrite shared memory."""
    with TemporaryDirectory() as directory:
        copy = Path(directory) / "database"
        for suffix, path in files.items():
            shutil.copyfile(path, Path(str(copy) + suffix))
        with copy.open("rb") as file:
            header = file.read(100)
        if len(header) != 100 or header[:16] != b"SQLite format 3\0":
            raise ValueError("Backup database has an invalid SQLite header.")
        page_size = int.from_bytes(header[16:18], "big")
        if page_size == 1:
            page_size = 65536
        size = copy.stat().st_size
        if (
            page_size < 512
            or page_size > 65536
            or page_size & (page_size - 1)
            or size % page_size
        ):
            raise ValueError("Backup database has an incomplete SQLite page.")
        # A current header page count detects truncation by whole pages.
        declared_pages = int.from_bytes(header[28:32], "big")
        if (
            declared_pages
            and header[24:28] == header[92:96]
            and declared_pages * page_size != size
        ):
            raise ValueError("Backup database length disagrees with its SQLite header.")
        with closing(sqlite3.connect(copy)) as db:
            if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("Backup database failed SQLite integrity_check.")
            yield db
