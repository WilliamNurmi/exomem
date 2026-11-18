# Apple Notes

Importer status: MVP (2026-11-13). Reads a Markdown export of Apple Notes, one file per note, and stores notes through the Markdown vault pipeline (the Obsidian one) under the source `apple_notes`.

## What is read

- Every `.md` file under the export folder (default `data/apple-notes/export/`, or `APPLE_NOTES_EXPORT_PATH`). Folders become the note's path.
- Images referenced from the notes, when the exporter wrote them next to the Markdown.

## Assumptions and limits

- Apple has no bulk export, so a local exporter must produce the Markdown first (see `export-options.md`). HTML exports are not read.
- Note dates come from the files (frontmatter when present, otherwise file times), so keep the exporter's timestamps.

## Run

```
pnpm ingest:apple-notes
```
