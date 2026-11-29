"""Export the active Music library's play counters without changing the library."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def main():
    if sys.argv[1:] == ["--help"]:
        print("Usage: pnpm export:apple-music\nSave a local Music snapshot under $DATA_DIR/apple-music.")
        return
    if sys.argv[1:]:
        sys.exit("Unexpected option. Run pnpm export:apple-music --help.")
    if sys.platform != "darwin":
        sys.exit("Run this exporter on the Mac with your Music library or import a Play Activity CSV.")
    script = Path(__file__).resolve().parents[1] / "ingestion/apple-music/export-library.js"
    result = subprocess.run(["/usr/bin/osascript", "-l", "JavaScript", str(script)], capture_output=True)
    if result.returncode:
        sys.exit(result.stderr.decode(errors="replace").strip() +
                 "\nOpen Music and check that your terminal can control Music in System Settings > Privacy & Security > Automation.")
    snapshot = json.loads(result.stdout)
    directory = Path(os.environ.get("DATA_DIR") or "data") / "apple-music"
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    digest = hashlib.sha256(result.stdout).hexdigest()
    target = directory / f"library-{digest}.json"
    with tempfile.NamedTemporaryFile(dir=directory, delete=False) as output:
        try:
            output.write(result.stdout)
            output.flush()
            os.replace(output.name, target)
        finally:
            Path(output.name).unlink(missing_ok=True)
    print(f"Library tracks: {snapshot['libraryTrackCount']}. "
          f"Tracks with listening evidence: {len(snapshot['tracks'])}. Snapshot: {target}")


if __name__ == "__main__":
    main()
