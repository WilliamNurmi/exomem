"""Prepare one original recording and its local recognizer's timed JSON for ingestion."""

import argparse
import hashlib
import json
import math
import mimetypes
import os
import shutil
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile


def checksum(path):
    with path.open("rb") as stream:
        digest = hashlib.sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def keep_audio(source, root):
    root.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=root) as temp, source.open("rb") as original:
        shutil.copyfileobj(original, temp)
        temp.flush()
        key = checksum(Path(temp.name))
        target = root / (key + source.suffix.lower())
        try:
            os.link(temp.name, target)
        except FileExistsError:
            if checksum(target) != key:
                raise ValueError(
                    "The staged recording differs from its audio checksum."
                )
    return key, target


def utterances(transcript):
    segments = transcript.get("segments")
    if not isinstance(segments, list) or not segments:
        raise ValueError(
            "Supply local transcript JSON with timed segments (start, end and text)."
        )
    result = []
    for index, segment in enumerate(segments):
        start, end, text = segment["start"], segment["end"], segment["text"]
        if not (
            math.isfinite(start)
            and math.isfinite(end)
            and 0 <= start <= end
            and isinstance(text, str)
        ):
            raise ValueError(
                f"Invalid time bounds or text for transcript segment {index}."
            )
        result.append(
            {
                "index": index,
                "startMs": round(start * 1000),
                "endMs": round(end * 1000),
                "text": text,
                "speakerKey": None,
            }
        )
    if not any(item["text"].strip() for item in result):
        raise ValueError("The transcript contains no searchable speech.")
    return result


def audio_metadata(source, staged):
    probe = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
            str(staged),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    info = json.loads(probe.stdout)
    if not info["streams"]:
        raise ValueError("The selected file has no audio stream.")
    stream = info["streams"][0]
    container = info["format"]
    created = container.get("tags", {}).get("creation_time") or stream.get(
        "tags", {}
    ).get("creation_time")
    if created:
        instant = datetime.fromisoformat(created.replace("Z", "+00:00"))
        created = (
            instant.astimezone(timezone.utc).isoformat() if instant.tzinfo else None
        )
    return {
        "basename": source.name,
        "sourcePath": str(staged),
        "fileSizeBytes": staged.stat().st_size,
        "durationSec": float(container["duration"])
        if "duration" in container
        else None,
        "sampleRate": int(stream["sample_rate"]) if stream.get("sample_rate") else None,
        "channels": stream.get("channels"),
        "mimeType": mimetypes.guess_type(source)[0],
        "recordedAt": {
            "source": "container_creation_time" if created else "file_mtime",
            "containerCreationTimeUtc": created,
            "folderFilenameLocal": None,
            "fileMtimeUtc": datetime.fromtimestamp(
                source.stat().st_mtime, timezone.utc
            ).isoformat(),
        },
    }


def prepare(source, transcript_file, engine, model, root, handoff):
    transcript = json.loads(transcript_file.read_text(encoding="utf-8"))
    spans = utterances(transcript)
    key, staged = keep_audio(source, root)
    folder = handoff / "loose"
    folder.mkdir(parents=True, exist_ok=True)
    output = folder / (key + ".transcript.json")
    previous = (
        json.loads(output.read_text(encoding="utf-8")) if output.exists() else None
    )
    if previous and previous["recording"]["externalKey"] != "loose/" + key:
        raise ValueError("Existing recording key differs from its handoff path.")
    # Preserve capture metadata when identical audio is selected again from another download.
    metadata = (
        previous["recording"].copy() if previous else audio_metadata(source, staged)
    )
    metadata.update(
        externalKey="loose/" + key,
        dateFolder="loose",
        sourcePath=str(staged),
        language=transcript.get("language"),
    )
    artifact = {
        "schemaVersion": 2,
        "recording": metadata,
        "speakers": [],
        "utterances": spans,
        "pipeline": {
            "engine": engine,
            "asrModel": model,
            "exporterVersion": "timed_segments_v1",
            "runId": 0,
            "runCompletedAt": None,
            "runtimeMs": None,
            "diarizer": None,
            "lid": None,
            "speakerIdentity": None,
            "exportedAt": previous["pipeline"]["exportedAt"] if previous else None,
        },
    }
    if artifact != previous:
        artifact["pipeline"]["exportedAt"] = datetime.now(timezone.utc).isoformat()
        with NamedTemporaryFile(
            dir=folder, mode="w", encoding="utf-8", delete=False
        ) as temp:
            try:
                json.dump(artifact, temp, ensure_ascii=False, allow_nan=False)
                temp.close()
                os.replace(temp.name, output)
            finally:
                Path(temp.name).unlink(missing_ok=True)
    return output


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument(
        "transcript",
        type=Path,
        help="JSON with segments in seconds and optional language",
    )
    parser.add_argument(
        "engine", help="Name of the local recognizer that produced the transcript"
    )
    parser.add_argument("model", help="Model used for this transcript")
    args = parser.parse_args()
    os.umask(0o077)
    store = Path(os.environ.get("DATA_DIR", "data")).resolve() / "recordings"
    handoff = Path(os.environ.get("RECORDINGS_HANDOFF_DIR") or store / "transcripts")
    output = prepare(
        args.audio.resolve(),
        args.transcript,
        args.engine,
        args.model,
        store / "originals",
        handoff,
    )
    print(
        f"Prepared {output}. Run pnpm ingest:recordings --dry-run, then pnpm ingest:recordings."
    )
