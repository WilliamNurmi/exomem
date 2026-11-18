# Obsidian vault source

This source ingests an Obsidian vault directly from the filesystem.

## Vault location

Set `OBSIDIAN_VAULT_PATH` in `.env` to the absolute vault folder; without it the
ingester reads `$DATA_DIR/obsidian` (a copy or symlink of the vault). iCloud-synced
vaults on macOS live under:

```text
$HOME/Library/Mobile Documents/iCloud~md~obsidian/Documents/<vault name>
```

`OBSIDIAN_VAULT_KEY` (default `obsidian_vault`) is the vault collection's stable
external id; keep it unchanged after the first ingest.

The vault is a live source. The ingester must only read from it:

- do not move, create, edit, delete, normalize, or copy files inside the vault
- do not write temporary files under the vault path
- do not use Obsidian app or CLI operations that could focus, open, or mutate notes
- do read files through Node filesystem APIs
- do guard Markdown reads with pre-read and post-read stat checks

## Accepted input

The ingester reads:

- Markdown notes (`.md`)
- YAML frontmatter/properties
- Obsidian wikilinks and embeds
- explicit Obsidian block anchors (`^block-id`)
- headings, tasks, tags, comments, Markdown links, and callouts as text/metadata
- vault-local attachments referenced from Markdown

By default, discovery honors `.obsidian/app.json` `userIgnoreFilters`: folders a
vault ignores there (templates or migration leftovers, for example) are not
primary ingestion inputs unless the run explicitly disables that policy.

Notes with `llm_owned: true` are skipped by default because they are generated
derivatives of source notes. Use `--include-llm-wiki=true` to include them. Folder-based exclusions are opt-in via `OBSIDIAN_LLM_OWNED_PATH_PREFIXES`.

## Identity and raw storage

Source key:

```text
obsidian
```

Collection:

```text
collection_type_key = obsidian_vault
external_id = vaultKey
```

Raw items:

- Markdown files use `raw_type_key = obsidian_markdown_file`
- referenced attachments use `raw_type_key = obsidian_attachment_file`
- Markdown raw items store exact file text in `text_payload`
- attachment raw items store metadata only, not binary payloads

Records:

- each ingested Markdown file becomes a `note_page`
- each explicit block anchor becomes a `note_block`
- note external id is the vault-relative path without `.md`
- block external id is the block id when globally unique, otherwise `path#^block-id`

## Retrieval layers

Obsidian reuses the note chunk type keys already used by Roam:

- `page_rendered_section`
- `page_outline_rendered`
- `block_canonical`
- `block_rendered`

Default Obsidian ingestion enables only:

- `page_rendered_section`
- `page_outline_rendered`

This suits vaults migrated from Roam, where former block references were
materialized into readable aliased Obsidian links: page-level rendered chunks
usually contain the semantic text without needing default block-level duplicate
chunks.

Default Obsidian windowing uses the same current Messenger-sized semantic search
profile:

- `window_200_100` (`targetTokenCount = 200`, `overlapTokenCount = 100`,
  `minimumTokenCount = 40`)

Rendered retrieval text filters
low-information Markdown lines such as horizontal rules, emoji-only accessory
aliases, and tag-only fragments. Short final windows are merged into the
previous page window when possible; if a page/group has no previous semantic
window and remains below the minimum, it is not vectorized as a standalone
semantic chunk.

## Validation queries

Useful local checks after ingestion:

```sql
SELECT s.key, r.record_type_key, count(*)
FROM records r
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'obsidian' AND r.deleted_at IS NULL
GROUP BY s.key, r.record_type_key
ORDER BY r.record_type_key;
```

```sql
SELECT tc.chunk_type_key, tc.profile_key, count(*)
FROM text_chunks tc
JOIN record_versions rv ON rv.id = tc.record_version_id
JOIN records r ON r.id = rv.record_id
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'obsidian' AND r.deleted_at IS NULL
GROUP BY tc.chunk_type_key, tc.profile_key
ORDER BY tc.chunk_type_key, tc.profile_key;
```

```sql
SELECT rr.relation_type_key, count(*)
FROM record_relations rr
JOIN records r ON r.id = rr.from_record_id
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'obsidian'
GROUP BY rr.relation_type_key
ORDER BY rr.relation_type_key;
```
