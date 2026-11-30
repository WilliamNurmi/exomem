# Recordings

The personal voice recordings source (`personal_recordings`): voice notes captured
with a recorder app that files audio by date (the reference setup uses the iOS app
"Just Press Record"), transcribed by an external transcription pipeline ("the
transcriber"), and handed to Exomem as versioned transcript artifacts.

Exomem does not transcribe audio itself. Any pipeline that writes artifacts in the
format below can feed this source.

## Loose recorder files

Offer ordinary recorder files alongside existing transcripts. Reuse matching v2 artifacts first.
For raw clips, use a local transcription tool that can supply timed segments and write the v2
handoff below. Include any decoder and model downloads in the setup plan. If the existing
transcriber is unavailable, a local FFmpeg decoder and a local speech recognizer such as
faster-whisper can supply audio and segments for an adapter. Keep unknown speakers unattributed.

For a local recognizer that emits timed JSON, use the adapter. For example, its input can be
`{"language":"en","segments":[{"start":0.0,"end":2.5,"text":"Meet at noon."}]}`.
Supply the actual engine and model names used for this transcript.

```sh
pnpm prepare:recording "/path/to/recording.m4a" "/path/to/segments.json" faster-whisper small
pnpm ingest:recordings --dry-run
pnpm ingest:recordings
```

The adapter needs Python and ffprobe. It preserves the original bytes under
`$DATA_DIR/recordings/originals` and writes the transcript under the configured handoff
directory with the stable key `loose/<audio SHA-256>`. Identical bytes share a recording,
including renamed downloads. The artifact retains the original name and container timestamp
or a labelled file-time fallback. Repeat with a revised transcript to version the same
recording. Verify a source-filtered search for one clip before transcribing the rest.

The first live import of valid personal recordings initializes an unnamed archive owner when
needed. A dry run leaves people untouched. An explicit `--author-person-id` selects an existing
person. The owner of a memo and the speakers identified in its transcript are separate fields.

## Audio store

```
<audio root>/         ← RECORDINGS_AUDIO_ROOT_DIR, for example the recorder app's iCloud Documents folder
  YYYY-MM-DD/          ← recording session date (device-local date)
      HH-MM-SS.m4a     ← start time of the individual recording (device-local, 24h)
```

Example: `2026-01-15/09-30-00.m4a`

The filename encodes the local start time of the clip. The original creation
timestamp, duration, codec and sample-rate metadata are embedded in the
QuickTime container and can be extracted with `ffprobe`. All files are
AAC-encoded (`audio/mp4`) and playable in any modern media player. iCloud may
evict file bytes at any time (a `.<name>.icloud` placeholder remains), so any
pipeline over this tree must tolerate non-materialized files.

Audio custody: exomem stores absolute paths into this tree
(`media_assets.storage_path`) but takes no byte custody in the PoC (no copy,
no content sha256).

## Handoff directory (transcript artifacts)

```
${DATA_DIR}/recordings/transcripts/            ← default data/recordings/transcripts (gitignored)
  YYYY-MM-DD/
      HH-MM-SS.transcript.json                 ← one artifact per recording
```

Artifacts are produced by the transcriber and consumed by
`pnpm ingest:recordings`. The artifact is the **only** contract between the two
sides: exomem never reads the transcriber database, and the transcriber
never writes to exomem. Artifacts are re-derivable from the transcriber DB at
any time; exomem keeps every ingested artifact verbatim in
`raw_items.payload_json` (raw-first), so re-chunking/re-rendering works without
the transcriber, and re-transcription simply produces changed artifacts that
ingest as new record versions.

## Transcript artifact schema v2

One JSON document per recording, written by the transcriber's exporter
(exporter version stamp in `pipeline.exporterVersion`). `schemaVersion` is
bumped on breaking changes; consumers must reject unknown major versions.

Changelog:

- **v2 (2026-07):** speakers carry persistent global identities from
  the transcriber's cross-recording speaker registry (`globalSpeakerId` — the
  transcriber DB primary key, rendered `S{id}`; `name` once human-confirmed;
  `matchSimilarity` / `matchMethod` provenance) and `pipeline.speakerIdentity`
  records the embedding model + threshold. exomem requires v2 and rejects v1
  artifacts with a re-export hint (no dual-version support — re-export the
  whole handoff dir).
- **v1 (2026-07):** initial contract.

```jsonc
{
  "schemaVersion": 2,
  "recording": {
    // Stable join key for recorder libraries or "loose/<audio SHA-256>". Must equal the artifact's
    // own relative path minus ".transcript.json". Stays stable across path moves.
    "externalKey": "2026-01-15/09-30-00",
    "dateFolder": "2026-01-15",              // relative date-folder key
    "basename": "09-30-00.m4a",
    "sourcePath": "/Users/…/2026-01-15/09-30-00.m4a", // absolute, at export time
    "recordedAt": {
      // Discriminator: which candidate the exporter recommends, in preference
      // order container_creation_time > folder_filename_local > file_mtime > none.
      "source": "container_creation_time",
      "containerCreationTimeUtc": "2026-01-15T08:30:00.000Z", // QuickTime creation_time (UTC), null if unavailable
      "folderFilenameLocal": "2026-01-15T09:30:00",           // naive device-local wall time from folder+filename, null if names don't parse
      "fileMtimeUtc": "2026-01-15T08:31:05.000Z"              // file mtime at export time, null if file not materialized
    },
    "durationSec": 60.0,           // from source container when probeable, else pipeline value
    "sampleRate": 48000,           // source container sample rate; null if unknown
    "channels": 1,                 // null if unknown
    "mimeType": "audio/mp4",
    "fileSizeBytes": 1048576,      // null if file not materialized at export time
    "language": "en",              // pipeline language decision; null when undetected
    "classHint": null              // opaque classification hint for downstream consumers; stored, not interpreted by ingestion; additive — absent on older artifacts
    "bulletDecoration": "[[Example Category]]", // opaque presentation hint chosen at capture time, for downstream consumers that write transcripts into notes; stored, not interpreted by ingestion; omitted when there is none
    "liveCapture": true            // the recording was published right after capture rather than in a backfill; stored, not interpreted by ingestion; omitted otherwise
  },
  "pipeline": {
    "engine": "faster-whisper",
    "asrModel": "large-v3",        // any model identifier
    "diarizer": "pyannote",        // null if diarization was skipped
    "exporterVersion": "transcriber_artifact_v2",
    "runId": 9,                    // transcriber transcription_runs.id (lab-local provenance)
    "runCompletedAt": "2026-01-15T09:00:00.000Z",
    "runtimeMs": 15000,            // null if unrecorded
    "lid": {                       // language-id summary; null when unavailable
      "language": "en",
      "probability": 0.97,
      "probeModel": "tiny",
      "confirmModel": "large-v3"
    },
    "speakerIdentity": {           // global-speaker matching provenance; null when the stage did not run
      "embeddingModel": "pyannote/wespeaker-voxceleb-resnet34-LM",
      "matchThreshold": 0.55
    },
    "exportedAt": "2026-01-16T12:00:00.000Z"
  },
  "speakers": [
    {
      "key": "S1",                 // stable within the artifact; joined by utterances.speakerKey
      "label": "S1",               // recording-local diarization label
      "globalSpeakerId": 1,        // transcriber global_speakers.id; null when unassigned (below quality gate)
      "globalLabel": "S1",         // "S{globalSpeakerId}"; null when unassigned
      "name": "Robin Halden",      // human-confirmed identity; null until confirmed
      "matchSimilarity": 0.86,     // cosine similarity of the winning match; null when unassigned
      "matchMethod": "auto"        // "auto" | "manual" | "new" | null
    }
  ],
  "utterances": [
    { "index": 0, "speakerKey": "S1", "startMs": 0, "endMs": 4210, "text": "…" }
    // speakerKey may be null (unattributed span). Utterances are ordered by index.
  ]
}
```

Speaker display preference everywhere in exomem (record bodies, chunks,
generated notes): `name` > `S{globalSpeakerId}` > local `label`.

Deliberately out of v1/v2 (transcriber DB retains full fidelity): word-level
timestamp arrays, raw ASR segments, diarization turns, confidence scores,
speaker embeddings.

### Idempotency & change semantics

- The exporter skips rewriting an artifact when its content — ignoring
  `pipeline.exportedAt` — is unchanged, so the file sha256 moves only on real
  content changes.
- exomem ingestion diffs artifact sha256 against stored raw items and record
  content signatures: new artifact → new record; changed artifact → new record
  version + re-chunk + re-embed; unchanged → no-op; artifacts that disappear →
  reported as orphans in run metrics, never auto-deleted (append-only source).

### occurredAt resolution (exomem side)

`records.occurred_at` = first available of:

1. `recordedAt.containerCreationTimeUtc` (already UTC)
2. `recordedAt.folderFilenameLocal` interpreted in the configured
   `localTimezone` (default: the machine's timezone)
3. `recordedAt.fileMtimeUtc`
4. null

The chosen source is stored as `occurred_at_source` and every candidate is
kept in record metadata, so stat-time fallbacks are always distinguishable
from container-derived timestamps.

## Exomem data model mapping

- Source `personal_recordings` (category `audio`); collection
  `recordings_library` / external id `just_press_record` (named after the reference recorder app).
- Raw items: `recording_transcript_json` (artifact verbatim + file sha256) and
  `recording_audio_file` (metadata-only pointer to the m4a: path, size,
  duration; `sha256` is a hash of the metadata payload, marked
  `sha256_kind: metadata_v1` — audio bytes are not read).
- Records: `record_type_key = voice_recording`, `modality = AUDIO`,
  `external_id = recording.externalKey`, author = the primary user.
- Record versions: rendered readable transcript in `body_text`
  (`[m:ss] Speaker: text` turn lines), `start_at`/`end_at`/`duration_ms`,
  `language_code`, `local_timezone`/`local_utc_offset_minutes`, pipeline +
  speaker map + recordedAt candidates in `metadata`.
- Media assets: one per m4a (`storage_path` = absolute audio path) linked via
  `record_version_assets` role `primary_audio`.
- Chunks: `transcript_window` layer, default single profile
  `transcript_400_120` with `merge_previous` short-final handling, so every
  recording keeps ≥1 chunk (short memos stay searchable).
- Vault references: recordings 🎧-linked from already-ingested Obsidian daily
  notes are marked `vault_referenced: true` (+ referencing note ids) in record
  metadata — feeds backfill prioritization and future near-duplicate
  suppression across dictated daily-note bullets and these transcripts.

## Commands

Ingest the handoff directory with `pnpm ingest:recordings` (target `recordings_ingest` in
`docs/configuration.md`). It is idempotent and safe to re-run.

Exomem only ingests and serves transcripts. Writing them back into a notes vault (which
folder, which note layout, which recordings are skipped) is personal workflow, so it
belongs in a private extension that builds on the ingested records: see
`docs/extensions.md`.
