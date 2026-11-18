# Notion

Importer status: MVP (2026-11-13). Reads Notion's **Markdown & CSV** workspace export and stores pages through the Markdown vault pipeline (the Obsidian one) under the source `notion`.

## What is read

- Every `.md` page under the unzipped export (default `data/notion/export/`, or `NOTION_EXPORT_PATH`).
- Before reading, the export is copied to a staging folder (default `<export>.exomem-vault`, or `--notes-staging-path`) where the 32-character ids Notion appends to file and folder names are removed and Markdown links are rewritten to match, so page titles are clean and links between pages resolve. The staging folder is rebuilt on every run; the export itself is never changed.
- Two pages with the same title in the same folder keep their ids.

## What is skipped

- Database `.csv` files are copied but not read as records. Database rows that Notion exports as pages are read like any page.
- Comments and page history (not part of the export).

## Run

```
pnpm ingest:notion
```
