# /// script
# requires-python = ">=3.11"
# dependencies = ["iphone-backup-decrypt==0.11.2"]
# ///
"""Stage Apple Messages or Location Log from a completed local iPhone backup."""

import argparse
import hashlib
import json
import math
import os
import re
import shlex
import sqlite3
from contextlib import closing
from datetime import datetime, timedelta, timezone
from decimal import ROUND_FLOOR, Decimal
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory

from iphone_backup import (
    SQLITE_SIDECARS,
    checked_database,
    extract_file,
    file_digest,
    manifest,
)

MESSAGES_DB = "Library/SMS/sms.db"
LOCATION_DOMAIN = "AppDomain-com.quinnium.LocationLog"
LOCATION_DB = "Library/Application Support/WhereWasI.sqlite"


def selected_files(cursor, source):
    if source == "location":
        rows = cursor.execute(
            "SELECT fileID, domain, relativePath, file FROM Files WHERE domain = ? AND flags = 1 "
            "AND relativePath IN (?, ?, ?, ?) ORDER BY relativePath",
            (
                LOCATION_DOMAIN,
                LOCATION_DB,
                *(LOCATION_DB + suffix for suffix in SQLITE_SIDECARS),
            ),
        )
        return [(row, PurePosixPath(row[2]).name) for row in rows]

    rows = cursor.execute(
        "SELECT fileID, domain, relativePath, file FROM Files WHERE domain IN ('HomeDomain', 'MediaDomain') "
        "AND flags = 1 AND relativePath LIKE 'Library/SMS/%' ORDER BY domain, relativePath"
    )
    selected = []
    for row in rows:
        relative = row[2].removeprefix("Library/SMS/")
        if (
            relative in {"sms.db" + suffix for suffix in ("", *SQLITE_SIDECARS)}
            and row[1] == "HomeDomain"
        ):
            selected.append((row, relative))
        elif relative.startswith(("Attachments/", "StickerCache/")):
            if (
                any(part in ("", ".", "..") for part in relative.split("/"))
                or "\\" in relative
            ):
                raise ValueError(
                    "Invalid relative attachment path in the backup manifest."
                )
            selected.append((row, relative))
    return selected


def location_fix(row):
    latitude, longitude, seconds, offset, *calendar = row
    if not (
        -90 <= latitude <= 90 and -180 <= longitude <= 180 and math.isfinite(seconds)
    ):
        raise ValueError("Invalid coordinates or timestamp in Location Log.")
    match = re.fullmatch(r"([+-])(\d{2}):?(\d{2})", offset or "")
    if not match or int(match[2]) > 23 or int(match[3]) > 59:
        raise ValueError("Invalid UTC offset in Location Log.")
    minutes = int(match[2]) * 60 + int(match[3])
    zone = timezone(timedelta(minutes=minutes if match[1] == "+" else -minutes))
    epoch = datetime(2001, 1, 1, tzinfo=timezone.utc)
    # Truncate Apple's fractional timestamp before converting it to a datetime.
    millis = (Decimal(str(seconds)) * 1000).to_integral_value(rounding=ROUND_FLOOR)
    instant = epoch + timedelta(milliseconds=int(millis))
    local = instant.astimezone(zone)
    if [
        local.year,
        local.month,
        local.day,
        local.hour,
        local.minute,
        local.second,
    ] != calendar:
        raise ValueError(
            "Location Log timestamp disagrees with its local calendar fields."
        )
    return {
        "latitude": latitude,
        "longitude": longitude,
        "dateAndTimeUTC": local.isoformat(timespec="milliseconds"),
    }


def write_locations(db, output):
    rows = db.execute(
        "SELECT ZLATITUDE,ZLONGITUDE,ZDATEANDTIMEUTC,ZTIMEZONE,ZYEAR,ZMONTH,ZDAY,ZHOUR,ZMINUTE,ZSECOND "
        "FROM ZLOGITEM ORDER BY ZDATEANDTIMEUTC, Z_PK"
    )
    with output.open("w", encoding="utf-8") as file:
        file.write("[")
        for index, row in enumerate(rows):
            if index:
                file.write(",\n")
            json.dump(location_fix(row), file, allow_nan=False)
        file.write("]\n")


def publish_snapshot(stage, store, inventory):
    receipt = json.dumps(inventory, ensure_ascii=True, sort_keys=True).encode()
    (stage / "backup-files.json").write_bytes(receipt)
    target = store / hashlib.sha256(receipt).hexdigest()
    try:
        stage.rename(target)
    except OSError:
        if (
            not target.is_dir()
            or (target / "backup-files.json").read_bytes() != receipt
        ):
            raise
        for name, entry in inventory.items():
            if file_digest(target / name) != entry["sha256"]:
                raise ValueError(
                    "An existing iPhone snapshot differs from its receipt."
                )
    return target


def stage_source(backup, source, data):
    root = data / source
    store = root / "iphone"
    store.mkdir(parents=True, exist_ok=True)
    db_name = "sms.db" if source == "apple-messages" else "WhereWasI.sqlite"
    with TemporaryDirectory(dir=store) as temp, manifest(backup) as (cursor, reader):
        stage = Path(temp) / "snapshot"
        stage.mkdir()
        inventory = {}
        for row, name in selected_files(cursor, source):
            target = stage / name
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                raise ValueError("Two backup paths resolve to the same staged file.")
            info = extract_file(
                backup, reader, row, target, sqlite_database=name == db_name
            )
            inventory[name] = {**info, "domain": row[1], "relativePath": row[2]}
        if db_name not in inventory:
            raise ValueError(
                f"This backup has no {source} database. Use the source's device export."
            )
        files = {
            suffix: stage / (db_name + suffix)
            for suffix in ("", *SQLITE_SIDECARS)
            if db_name + suffix in inventory
        }
        with checked_database(files) as db:
            if source == "location":
                derived = stage / "locations.json"
                write_locations(db, derived)
            else:
                derived = stage / "chat.db"
                with closing(sqlite3.connect(derived)) as out:
                    db.backup(out)
                    out.execute("PRAGMA journal_mode=DELETE").fetchone()
        inventory[derived.name] = {
            "sha256": file_digest(derived),
            "size": derived.stat().st_size,
        }
        snapshot = publish_snapshot(stage, store, inventory)
    if source == "location":
        output = root / ("iphone-" + snapshot.name + ".json")
        try:
            os.link(snapshot / "locations.json", output)
        except FileExistsError:
            if file_digest(output) != inventory["locations.json"]["sha256"]:
                raise ValueError(
                    "An existing Location Log export differs from the verified snapshot."
                )
        print("Run pnpm ingest:location --input-path=" + shlex.quote(str(output)))
    else:
        print(
            "Run pnpm ingest:apple-messages --source-dir="
            + shlex.quote(str(snapshot / "chat.db"))
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", choices=("apple-messages", "location"))
    parser.add_argument(
        "backup", type=Path, help="Folder containing the completed backup manifest"
    )
    args = parser.parse_args()
    os.umask(0o077)
    stage_source(
        args.backup.expanduser().resolve(),
        args.source,
        Path(os.environ.get("DATA_DIR", "data")).resolve(),
    )
