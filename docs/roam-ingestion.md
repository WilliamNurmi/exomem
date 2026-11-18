# Roam Ingestion (JSON Bulk)

This document describes the Roam JSON bulk ingestion pipeline implemented in:
- `src/ingestion/roam/*`
- `src/scripts/ingest-roam.ts`

## Supported input shape

The ingester accepts one Roam JSON export file (`PageNode[]`) containing page nodes and recursively nested block nodes.

Key requirements:
- top-level payload must be a JSON array
- page UIDs must be unique
- block UIDs must be unique
- page/block UID namespaces must not collide

The validator fails fast on hard shape violations.

## Canonical mapping

Roam entities map into existing Exomem primitives:
- `note_page` records (`external_id = page uid`)
- `note_block` records (`external_id = block uid`)
- one root collection per source:
  - `collection_type_key = roam_graph`
  - `external_id = roam_graph_root`

Persisted relation types:
- `outline_parent`
- `ref_page`
- `ref_block`
- `embed_block`
- `embed_page`

Unresolved references are preserved via placeholder records (`metadata.pending = true`).

## Retrieval views

The ingester can write chunk text views:
- `block_canonical`
- `block_rendered`
- `page_rendered_section`
- `page_outline_rendered`

Default Roam ingestion persists:
- `page_rendered_section`
- `page_outline_rendered`

The layer builder also supports `block_canonical` and `block_rendered` for development.

All persisted Roam views use source-specific windowed chunking profiles (no atomic-only Roam mode):
- default profile: `window_400_200`
- source of truth: `src/ingestion/chunking/profiles.ts`
- windows are owner-scoped and group-scoped, so they never cross unrelated block/page-section boundaries

Roam unitisation model:
- `block_canonical` and `block_rendered`:
  - split long single-block text into deterministic intra-block units before windowing
  - fallback order: paragraph, line, sentence, hard split
- `page_rendered_section`:
  - split each section into ordered rendered outline-line units
  - chunk owner stays page record version
  - line provenance points to source block record versions when available
- `page_outline_rendered`:
  - split each page into one page-title line plus top-level rendered bullet lines only
  - no descendant block lines are included
  - chunk owner stays page record version
  - top-level bullet provenance points to source block record versions

Equivalent short-view outputs across active profiles are deduplicated (the smallest matching profile key is retained).

`block_rendered` is persisted when:
- rendered text differs from canonical, or
- the source block is ref/embed-only.

Render safety:
- normal long-view handling is lossless through windowing
- any hard `maxOutputChars` cap is explicit (`render_output_char_cap` warnings), never silent ellipsis truncation

Reconstruction contract:
- every windowed chunk stores `metadata.chunk_join_delimiter`
- every `text_chunk_sources` row stores `metadata.chunk_text_char_start` and `metadata.chunk_text_char_end`
- these fields allow exact read-view reconstruction from persisted chunk rows (including overlapped windows)

## Running ingestion

```bash
pnpm ingest:roam
```

Useful flags:
- `--source-dir=...`
- `--export-file-path=...`
- `--file-name-contains=...`
- `--page-limit=...`
- `--block-limit=...`
- `--dry-run=true`

## Roam-only cleanup (preserve Messenger data)

```bash
pnpm db:cleanup:roam
```

Dry-run counts:

```bash
pnpm db:cleanup:roam -- --dry-run=true
```

Do not use global `pnpm db:wipe` when iterating on Roam in a shared database.

## Validation SQL snippets

### Basic cardinalities by record type

```sql
SELECT record_type_key, COUNT(*)
FROM records r
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'roam_research'
GROUP BY record_type_key
ORDER BY record_type_key;
```

### Relation counts by type

```sql
SELECT rr.relation_type_key, COUNT(*)
FROM record_relations rr
JOIN records r ON r.id = rr.from_record_id
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'roam_research'
GROUP BY rr.relation_type_key
ORDER BY rr.relation_type_key;
```

### Retrieval chunk readiness

```sql
SELECT tc.chunk_type_key, tc.profile_key, COUNT(*)
FROM text_chunks tc
JOIN record_versions rv ON rv.id = tc.record_version_id
JOIN records r ON r.id = rv.record_id
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'roam_research'
GROUP BY tc.chunk_type_key, tc.profile_key
ORDER BY tc.chunk_type_key, tc.profile_key;
```

### Token distribution by chunk type + profile

```sql
SELECT
  tc.chunk_type_key,
  tc.profile_key,
  percentile_cont(0.50) WITHIN GROUP (ORDER BY tc.token_count) AS token_p50,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY tc.token_count) AS token_p95,
  MAX(tc.token_count) AS token_max
FROM text_chunks tc
JOIN record_versions rv ON rv.id = tc.record_version_id
JOIN records r ON r.id = rv.record_id
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'roam_research'
GROUP BY tc.chunk_type_key, tc.profile_key
ORDER BY tc.chunk_type_key, tc.profile_key;
```

### Page-section provenance (block-source lines)

```sql
SELECT
  tc.id AS text_chunk_id,
  tc.chunk_type_key,
  tc.profile_key,
  COUNT(DISTINCT tcs.source_record_version_id) AS source_version_count
FROM text_chunks tc
JOIN text_chunk_sources tcs ON tcs.text_chunk_id = tc.id
JOIN record_versions rv ON rv.id = tc.record_version_id
JOIN records r ON r.id = rv.record_id
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'roam_research'
  AND tc.chunk_type_key = 'page_rendered_section'
GROUP BY tc.id, tc.chunk_type_key, tc.profile_key
ORDER BY tc.id;
```

### Zero unexpected ellipsis markers

```sql
SELECT COUNT(*) AS unexpected_ellipsis_chunks
FROM text_chunks tc
JOIN record_versions rv ON rv.id = tc.record_version_id
JOIN records r ON r.id = rv.record_id
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'roam_research'
  AND tc.text LIKE '%…%';
```

### Duplicate short-view suppression check

```sql
SELECT
  tc.chunk_type_key,
  tc.record_version_id,
  tc.chunk_index,
  tc.text,
  COUNT(*) AS duplicate_profiles
FROM text_chunks tc
JOIN record_versions rv ON rv.id = tc.record_version_id
JOIN records r ON r.id = rv.record_id
JOIN sources s ON s.id = r.source_id
WHERE s.key = 'roam_research'
GROUP BY tc.chunk_type_key, tc.record_version_id, tc.chunk_index, tc.text
HAVING COUNT(*) > 1
ORDER BY duplicate_profiles DESC;
```
