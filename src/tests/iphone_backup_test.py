"""Exercise the backup export commands against constructed Apple manifests."""

import hashlib
import json
import os
import plistlib
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path


class BackupExportTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.backup = self.root / "backup"
        self.backup.mkdir()
        for name, info in (
            ("Manifest", {"IsEncrypted": False}),
            ("Status", {"SnapshotState": "finished"}),
        ):
            (self.backup / (name + ".plist")).write_bytes(plistlib.dumps(info))
        self.manifest = sqlite3.connect(self.backup / "Manifest.db")
        self.addCleanup(self.manifest.close)
        self.manifest.execute(
            "CREATE TABLE Files (fileID, domain, relativePath, flags, file)"
        )
        self.domain = "AppDomainGroup-group.net.whatsapp.WhatsApp.shared"
        self.data = self.root / "data"

    def add(self, domain, name, content, size=None, digest=None):
        key = hashlib.sha1((domain + "-" + name).encode()).hexdigest()
        path = self.backup / key[:2] / key
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(content)
        metadata = {"Size": len(content) if size is None else size}
        if digest is not None:
            metadata["Digest"] = plistlib.UID(2)
        archive = {
            "$top": {"root": plistlib.UID(1)},
            "$objects": ["$null", metadata, digest or b""],
        }
        self.manifest.execute(
            "INSERT INTO Files VALUES (?, ?, ?, 1, ?)",
            (key, domain, name, plistlib.dumps(archive, fmt=plistlib.FMT_BINARY)),
        )
        self.manifest.commit()
        return path

    def export(self, source, ok=True):
        args = (
            ["export-whatsapp-ios.py"]
            if source == "whatsapp"
            else ["export-iphone.py", source]
        )
        result = subprocess.run(
            [sys.executable, "src/scripts/" + args[0], *args[1:], str(self.backup)],
            check=False,
            capture_output=True,
            text=True,
            env={**os.environ, "DATA_DIR": str(self.data)},
        )
        self.assertEqual(result.returncode == 0, ok, result.stderr)
        return result

    def database(self, sql):
        path = self.root / "fixture.sqlite"
        with closing(sqlite3.connect(path)) as db:
            db.executescript(sql)
        return path

    def test_completed_sqlite_size_discrepancy_validates_pages_and_manifest_digest(
        self,
    ):
        content = self.database(
            "CREATE TABLE chats(id); INSERT INTO chats VALUES (1);"
        ).read_bytes()
        path = self.add(
            self.domain,
            "ChatStorage.sqlite",
            content,
            len(content) + 4096,
            hashlib.sha1(content).digest(),
        )
        self.export("whatsapp")
        receipt = self.data / "whatsapp/ios/snapshot.json"
        good = receipt.read_bytes()
        observed = json.loads(good)["files"][0]
        self.assertEqual(
            (observed["size"], observed["manifestSize"]),
            (len(content), len(content) + 4096),
        )
        path.write_bytes(content[:-4096])
        self.assertIn("digest", self.export("whatsapp", False).stderr)
        self.assertEqual(receipt.read_bytes(), good)

    def test_truncated_database_and_media_size_mismatch_stop_publication(self):
        content = self.database("CREATE TABLE chats(id);").read_bytes()
        path = self.add(
            self.domain, "ChatStorage.sqlite", content[:-4096], len(content)
        )
        self.assertIn("SQLite header", self.export("whatsapp", False).stderr)
        path.write_bytes(content)
        self.add(self.domain, "Media/file.bin", b"short", 99)
        self.assertIn("size differs", self.export("whatsapp", False).stderr)
        self.assertFalse((self.data / "whatsapp/ios/snapshot.json").exists())

    def test_apple_messages_recovers_wal_and_keeps_unchanged_sources_on_replay(self):
        path = self.database("CREATE TABLE message(text);")
        with closing(sqlite3.connect(path)) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("INSERT INTO message VALUES ('synthetic memo')")
            db.commit()
            original = path.read_bytes()
            wal = Path(str(path) + "-wal").read_bytes()
            self.add("HomeDomain", "Library/SMS/sms.db", original)
            self.add("HomeDomain", "Library/SMS/sms.db-wal", wal)
        self.add("MediaDomain", "Library/SMS/Attachments/a/photo.png", b"synthetic")
        self.add("HomeDomain", "Library/Mail/unrelated", b"unselected")
        self.export("apple-messages")
        self.export("apple-messages")
        snapshots = list((self.data / "apple-messages/iphone").iterdir())
        self.assertEqual(len(snapshots), 1)
        snapshot = snapshots[0]
        self.assertEqual((snapshot / "sms.db").read_bytes(), original)
        self.assertEqual((snapshot / "sms.db-wal").read_bytes(), wal)
        self.assertEqual(
            (snapshot / "Attachments/a/photo.png").read_bytes(), b"synthetic"
        )
        self.assertNotIn("unrelated", (snapshot / "backup-files.json").read_text())
        with closing(sqlite3.connect(snapshot / "chat.db")) as db:
            self.assertEqual(
                db.execute("SELECT text FROM message").fetchone()[0], "synthetic memo"
            )

    def test_location_conversion_checks_calendar_and_is_repeatable(self):
        path = self.database("""
            CREATE TABLE ZLOGITEM(Z_PK, ZLATITUDE, ZLONGITUDE, ZDATEANDTIMEUTC, ZTIMEZONE,
                                  ZYEAR, ZMONTH, ZDAY, ZHOUR, ZMINUTE, ZSECOND);
            INSERT INTO ZLOGITEM VALUES(1, 10.0, 20.0, 10.9999999, '+0200', 2001, 1, 1, 2, 0, 10);
        """)
        self.add(
            "AppDomain-com.quinnium.LocationLog",
            "Library/Application Support/WhereWasI.sqlite",
            path.read_bytes(),
        )
        self.export("location")
        self.export("location")
        outputs = list((self.data / "location").glob("*.json"))
        self.assertEqual(len(outputs), 1)
        self.assertEqual(
            json.loads(outputs[0].read_text())[0]["dateAndTimeUTC"],
            "2001-01-01T02:00:10.999+02:00",
        )
        with closing(sqlite3.connect(path)) as db:
            db.execute("UPDATE ZLOGITEM SET ZDAY=2")
            db.commit()
        self.manifest.execute("DELETE FROM Files")
        self.add(
            "AppDomain-com.quinnium.LocationLog",
            "Library/Application Support/WhereWasI.sqlite",
            path.read_bytes(),
        )
        self.assertIn("calendar", self.export("location", False).stderr)
        self.assertEqual(list((self.data / "location").glob("*.json")), outputs)

    def test_unfinished_backup_and_absent_selected_source(self):
        self.assertIn(
            "no apple-messages database", self.export("apple-messages", False).stderr
        )
        (self.backup / "Status.plist").write_bytes(
            plistlib.dumps({"SnapshotState": "running"})
        )
        self.assertIn("incomplete", self.export("location", False).stderr)
