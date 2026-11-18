# Obsidian Ingestion

Obsidian ingestion adds a native Markdown vault source while preserving the
existing note retrieval contract used by Roam.

## Commands

Dry-run:

```bash
pnpm ingest:obsidian -- --dry-run=true --profile=true
```

Full import:

```bash
pnpm ingest:obsidian -- --profile=true
```

Clean only Obsidian rows:

```bash
pnpm db:cleanup:obsidian -- --dry-run=true
pnpm db:cleanup:obsidian
```

The global wipe command is not needed for Obsidian iteration.

## Default Behavior

The vault path comes from `OBSIDIAN_VAULT_PATH` in `.env` (or `--vault-path`);
without either the ingester reads `$DATA_DIR/obsidian`. iCloud-synced vaults on
macOS live under:

```text
$HOME/Library/Mobile Documents/iCloud~md~obsidian/Documents/<vault name>
```

The ingester:

- reads the vault directly without writing anything under the vault path
- excludes `.git`, `.obsidian`, macOS system files, and Obsidian ignored paths
- skips `llm_owned: true` notes unless `--include-llm-wiki=true`
- ingests referenced attachment metadata without copying attachment bytes
- fails if a Markdown file changes between pre-read and post-read stat checks
- stores exact raw Markdown in `raw_items.text_payload`

The default folder-prefix list is empty. To exclude generated folders in your own vault, set `OBSIDIAN_LLM_OWNED_PATH_PREFIXES` to their comma-separated vault-relative prefixes. The per-run override is `--llm-owned-path-prefixes`. Use `--include-llm-wiki=true` to include both marked notes and notes under those prefixes.

## Incremental Sync (repeat runs)

`pnpm ingest:obsidian` is incremental by default: every run scans, reads, and
renders the whole vault (required for vault-wide link resolution and embed
rendering), then converges the database to the observed state while writing
only the diff:

- raw Markdown/attachment items are stored only for files whose sha256 changed
  since the last stored raw item; new record versions of unchanged files link
  to the latest existing raw item
- records are created/updated only for new/changed/restored notes; a new
  `record_version` is created only when the content signature changes
- chunks are compared per owner version through a fingerprint over
  `(chunk_type, profile, chunk_index, chunking_version, md5(text))` tuples
  (stored side computed in SQL, desired side from the freshly rendered chunk
  rows); only drifted owners are deleted, rebuilt, and re-embedded. Because the
  fingerprint covers the fully rendered chunk inputs, cross-note render
  dependencies (page/block embeds, expanded block refs, unaliased link titles)
  invalidate exactly the affected owners even when their own files did not
  change
- chunks missing an embedding for the active embedding model are healed in
  place from their stored texts — this covers interrupted runs and embedding
  model swaps without any chunk rebuild
- relations are upserted with an `IS DISTINCT FROM` change guard and stale
  relations are deleted by key diff; superseded versions' chunks are deleted
  after the new current version is activated
- notes whose files disappeared are soft-deleted (queries exclude them; their
  chunks are retained so a restored file heals without re-embedding). Renames
  are delete+create under path identity

An immediate re-run is a quick no-op and reports an
all-zero `syncPlan` block in the run metrics. `--chunk-refresh-mode=all`
forces a full chunk rebuild + re-embed (for renderer/profile changes made
without version stamp bumps). `--dry-run=true` computes and reports the same
diff plan without writing.

Limited imports (`--note-limit`, `--file-limit`, glob filters) remain
dry-run-only because stale-record reconciliation and relation diffing require
full-vault scope. Embeddings for previously commissioned models survive on
unchanged chunks but are dropped when a chunk is rebuilt; only the active
model is (re)embedded.

## Canonical Model

Obsidian records use the shared note record types:

- `note_page`: one per ingested Markdown file
- `note_block`: one per explicit `^block-id` anchor

Relations emitted:

- `outline_parent`: page to anchored block
- `ref_page`: normal wikilinks to notes
- `ref_block`: normal wikilinks to blocks
- `embed_page`: embedded note links
- `embed_block`: embedded block links

Markdown links and unresolved Obsidian links remain in metadata/warnings rather
than creating placeholder records in this phase.

## Retrieval Views

Default layers:

- `page_rendered_section`
- `page_outline_rendered`

Additional layer types used in development:

- `block_canonical`
- `block_rendered`

Rendered text strips Obsidian link syntax. Aliased links render as the alias
text. Unaliased block links and text embeds may expand target text with cycle and
size caps. Hidden Obsidian comments are omitted from rendered retrieval text but
remain available in the raw Markdown.

List and task lines keep their outline position as canonical two-space-per-depth
leading indentation (source tabs count as two spaces); interior whitespace is
still collapsed. Notes shorter than the window profile's minimum token count
keep one whole-text chunk instead of being dropped — every active page stays
reachable by semantic and lexical search.

## Configuration Notes

Relevant flags:

- `--vault-path=<path>`
- `--vault-key=<key>`
- `--honor-obsidian-ignore-filters=true|false`
- `--include-llm-wiki=true|false`
- `--include-attachments=true|false`
- `--include-unreferenced-attachments=true|false`
- `--note-limit=<number>`
- `--file-limit=<number>`
- `--embedding-backend-type=openai_compatible|deterministic`

Use deterministic embeddings only for tests or debugging.

## Roam Coexistence

Roam and Obsidian ingestion can run side by side. After migrating a Roam graph
to an Obsidian vault, make Obsidian the active note source once a full import
and spot check succeed. Existing local Roam rows can then be removed with:

```bash
pnpm db:cleanup:roam -- --dry-run=true
pnpm db:cleanup:roam
```
