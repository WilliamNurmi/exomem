# Apple Voice Memos

Exomem imports Voice Memos from a copy of the Mac’s recordings library. Each downloaded recording becomes an audio record with its original file, title, recording time and duration. Apple’s transcript, when available, becomes the searchable body.

## Copy the library

1. Open Voice Memos on the Mac and check **All Recordings**. For recordings made on another device, both devices need the same Apple Account and Voice Memos enabled in iCloud. Allow time for the list and the audio to download. [Apple’s sync guide](https://support.apple.com/guide/voice-memos/vma6cc4d0571/mac)
2. To generate a transcript through Voice Memos, select the recording and open its transcription. Availability depends on the device, OS and language. [Apple’s transcription guide](https://support.apple.com/guide/voice-memos/vm4a03609f0d/mac)
3. Quit Voice Memos. In Finder, use **Go → Go to Folder** and enter `~/Library/Group Containers/group.com.apple.VoiceMemos.shared/Recordings`. On older systems, also check `~/Library/Application Support/com.apple.voicememos/Recordings`. Copy the contents into an empty snapshot directory. Include the SQLite journal files if present and preserve audio filenames and subdirectories. Keep this copy as the raw export. For subsequent exports, use a fresh directory and retain prior snapshots for their audio links.

An invented snapshot laid out under the default data directory looks like this.

```text
apple-voice-memos/
  CloudRecordings.db
  20200101 120000.m4a
  20200101 120000.m4a.apple-speech.json    (optional)
```

## Recording identity and transcript format

The SQLite table `ZCLOUDRECORDING` holds the recording’s identity and metadata. The importer reads active rows with a null `ZEVICTIONDATE` and uses `ZUNIQUEID` for identity across renames and exports.

| Field | Invented value | Meaning |
| --- | --- | --- |
| `ZUNIQUEID` | `10000000-0000-4000-8000-000000000101` | Stable recording identifier |
| `ZPATH` | `20200101 120000.m4a` | Audio path in the library |
| `ZCUSTOMLABELFORSORTING` | `Garden sketch` | Display title, with text fallbacks in `ZENCRYPTEDTITLE` and `ZCUSTOMLABEL` |
| `ZDATE` | `599572800` | Seconds since 2001-01-01 00:00 UTC |
| `ZDURATION` | `12.5` | Duration in seconds |

M4A recordings can contain UTF-8 JSON in a `tsrp` atom under QuickTime user data, including `moov/trak/udta` and `moov/trak/mdia/udta`. QTA recordings can use the indexed metadata key `com.apple.VoiceMemos.tsrp` in a `meta` atom. The importer walks the atom headers to find the transcript. [TSRP format reference](https://github.com/mattt/TSRP)

```json
{
  "attributedString": {
    "attributeTable": [{"timeRange": [0, 1]}, {"timeRange": [1, 2]}],
    "runs": ["Plant ", 0, "basil.", 1]
  },
  "locale": {"identifier": "en_US", "current": 0}
}
```

Joining the text runs preserves punctuation and whitespace. Apple may omit the locale, store a plain string, store an empty transcript, or omit the atom entirely. Exomem retains the original JSON, including timing attributes, and indexes the joined text.

## Optional on-device transcription

For a recording that needs a transcript or a different recognition language, run the Swift helper on the **copied audio**. It requires macOS 26 or later, Swift from Xcode or Command Line Tools, and an Apple Dictation locale supported on that Mac. The first run may download Apple’s language model. Recognition runs on the Mac. Pick the locale for the speech in each recording. [Apple DictationTranscriber](https://developer.apple.com/documentation/speech/dictationtranscriber)

```sh
swift src/ingestion/apple-voice-memos/transcribe.swift "data/apple-voice-memos/20200101 120000.m4a" en-US
```

On success the helper writes `<audio-filename>.apple-speech.json` atomically. The version 1 sidecar contains `engine` (`apple_dictation`), `audioSHA256`, `locale` and `text`. Keep it with the recording. Ingestion verifies its checksum and prefers its nonempty text over the embedded transcript. An empty dictation result falls back to embedded text when available. The stored locale describes the recognizer language.

## Import and verification

```sh
pnpm ingest:apple-voice-memos --dry-run
pnpm ingest:apple-voice-memos
```

The default input is `$DATA_DIR/apple-voice-memos`. Use `--source-dir=<snapshot-directory>` for another copy. The run reports the active library row count, missing audio count, imported recording count and count with transcript text. Missing and zero-byte iCloud files are deferred until downloaded. Audio files without recognized speech remain available through their recording and primary audio asset.

The source key is `apple_voice_memos`, the record type is `voice_recording`, and searchable passages use `transcript_window`. Raw items retain the selected library row, the audio checksum and file reference, and each available transcript verbatim. Re-importing an unchanged snapshot creates zero versions and embeddings. A changed title, audio file or transcript produces a new version under the same recording ID. An incomplete library snapshot keeps previously imported recordings. A fresh copy of the same audio can reuse its previously imported dictation even when that copy lacks the sidecar.
