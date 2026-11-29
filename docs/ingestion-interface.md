# Ingestion Interface Contract (PoC v2)

This document defines the reusable ingestion interface for adding new source-specific
ingestion modules. Every source persists
through the shared incremental sync engine: incremental sync and repeated export drops
are the default contract, not wipe-and-rebuild.

## Goals

- Keep each source module independent (Messenger, Twitter, Roam, Obsidian, …) while
  sharing one lifecycle, one persistence engine, and one provenance contract.
- Re-running ingestion with an unchanged export converges to a no-op (no new rows, no
  re-embeddings); a newer export re-writes only drifted records/chunks and embeds only
  new or changed text.
- Lossy exports never destroy earlier-seen data on additive sources.
- Keep provenance complete from canonical records/chunks back to raw source payloads.

## Layering

```
src/ingestion/core/          run lifecycle (sources, import_batches, ingestion_runs)
src/ingestion/engine/        incremental sync engine (this contract's heart)
src/ingestion/chunking/      shared chunk building (windows, profiles, token counters)
src/ingestion/vectorization/ embedding services + chunk_embeddings persistence
src/ingestion/<source>/      discovery + parse + transform + bundle assembly
```

### `SourceIngestor<TConfig>` and `runIngestion(...)` (unchanged)

A source module still exports one `SourceIngestor` (`src/ingestion/core/types.ts`) and
runs under `runIngestion` (`src/ingestion/core/run-ingestion.ts`), which upserts the
source row, creates `import_batches` + `ingestion_runs`, and records success/failure
with metrics. This lifecycle is unchanged from PoC v1.

## The sync engine (`src/ingestion/engine`)

A source's persistence step assembles a `SourceSyncBundle` and calls
`persistSourceSync(config, bundle)`. The engine owns all writes to: collections,
raw_items, records, record_versions, record_version_raw_items, record_relations,
media_assets, record_version_assets, record_locations, text_chunks, text_chunk_sources, chunk_embeddings —
plus current-version activation, superseded-version chunk cleanup, and the stale-record
sweep. People/person_identities, record_participants, and collection_members remain
source-side (people resolution is genuinely source-specific); sources reconcile them
around the engine call using the record/collection id maps in the engine result.

### The bundle

- `collections`: upserted by `(sourceId, collectionTypeKey, externalId)`; records
  reference them via `collectionKey`.
- `records`: `SyncRecordDraft[]` — identity `(recordTypeKey, externalId)`, resolved
  author ids, record metadata, a `contentSignature`, a full version draft (the engine
  injects the signature into version metadata under the scope's signature key), and
  `rawItemLinks` resolved against the latest raw item per source path.
- A version can carry ordered GPS observations in `version.locations`. The engine writes
  them to `record_locations` before activating the version. A source with an empty
  chunk scope can omit vectorization and run the sync inside its own database transaction.
- Additive observations can set `policies.accumulateRawItemLinks` to retain evidence
  from earlier versions and attach newly encountered exports to an unchanged version.
- `rawItems`: content-addressed via `sha256`; the engine inserts only paths whose latest
  stored sha differs (raw-first: every export drop's payloads are kept, unchanged
  re-drops write nothing).
- `relations`: identity-referenced edges; resolved against the bundle first, then stored
  records (so additive sources can point at earlier-seen records).
- `mediaAssets` + `versionAssetLinks`: upserted by `(sourceId, storagePath)` when
  sha/deletedAt drifted; links attach to active owner versions.
- `buildDesiredChunkRows(context)`: callback returning the complete desired chunk row
  set for all chunk owners (invoked with active version ids; dry-run uses synthetic
  ids). Unit-based sources (Obsidian, Roam) build rows declaratively via
  `buildWindowedChunkRowsFromUnits`; Messenger/Twitter adapt their transcript/document
  builders. Each row carries its own `chunkingVersion`.

### The plan

For each record the engine compares the draft `contentSignature` against the stored
current version's signature (`content_signature_v1` by default; override per record
type via `scope.signatureMetadataKeyByRecordTypeKey`, e.g. messenger transcripts use
`transcript_signature_v1`):

- `create` — no stored record; `update` — signature changed, restore, or collection
  moved; `skip` — no writes at all (timestamps untouched).
- New versions are created only on signature change; the previous version's chunks are
  deleted after activation (they are unreachable garbage; soft-deleted records keep
  their chunks so restores are free).
- Chunk sync is a stateless fingerprint diff: desired rows are built in memory and
  compared per owner version over sorted
  `(chunk_type_key, profile_key, chunk_index, chunking_version, md5(text))` tuples.
  Owners rebuild iff forced (new version), the fingerprint differs, or
  `chunkRefreshMode=all`. Only rebuilt owners are vectorized.
- Embedding heal: kept owners with chunks missing an embedding for the active model are
  re-embedded from stored chunk texts (covers crashes and model swaps).
- Relations are diffed against the stored set and upserted with an
  `IS DISTINCT FROM` guard; stale edges are deleted per policy.
- Dry-run computes the same plan read-only and reports it in `syncPlan` metrics.

### Policies

```ts
policies: {
  staleRecords: 'soft-delete' | 'keep',
  relationReconciliation: 'source-scope' | 'bundle-from-scope',
  unresolvedRelations: 'throw' | 'skip',
}
```

- **Mirror sources** (Obsidian, Roam — the export is a full snapshot): `soft-delete`
  stale records missing from the bundle (restored on reappearance), `source-scope`
  relation reconciliation (deleted notes lose their edges), `throw` on unresolved
  relations.
- **Additive sources** (Messenger, Twitter — exports lose earlier-seen data over time,
  e.g. deleted accounts, pruned threads, deleted tweets): `keep` (never delete),
  `bundle-from-scope` (only edges from records present in the current bundle are
  reconciled; edges from earlier-seen records survive), `skip` unresolved.
- Author continuity: a draft may set `authorContinuity: 'prefer-stored'` so updates
  keep the stored author when the incoming one is degraded (messenger uses this for
  deleted-account tombstones like "Facebook User").

## Data contract expectations

Every ingestion module must guarantee:

- **Dump-stable identity.** `(recordTypeKey, externalId)` must not depend on export
  pagination, file layout, mutable titles, or renameable display names. (Messenger's v1
  keys violated this; identity v2 — `msg_v2:{threadId}:{ts}:{contentSha}:{occurrence}` —
  is the default, with `pnpm migrate:messenger:identity-v2` for v1-era records.)
- **Dump-stable order keys.** `sourceOrderKey` must sort identically across export
  drops (record rows are only rewritten when the content signature changes).
- **Signature-covered mutability.** Any record-level field that must propagate on
  re-ingest has to be derivable from signature-covered inputs.
- Raw and normalized text hashes captured for traceability; raw item drafts carry a
  content `sha256`.
- A module-level `ingesterVersion` bump when parsing/normalization/chunking behavior
  changes (run-level provenance only — it never forces new record versions).

### Version stamp discipline (required)

Re-ingestion idempotency depends on per-record **behavior stamps** carried inside the
content signature payload and stored on `record_versions.metadata`:

- Bump `normalization_version` when parsing/normalization or timestamp derivation
  semantics change.
- Bump `parser_version` / `renderer_version` (sources that stamp them) when
  parse/render behavior changes.
- Chunking/profile changes usually need **no stamp**: the chunk fingerprint diff
  rebuilds exactly the owners whose chunk sets drifted. Bump `chunking_version` when
  boundary logic changes in ways that should re-version records whose signature covers
  it (e.g. messenger transcripts), and use `--chunk-refresh-mode=all` for semantics
  changes without version bumps.
- If the signature payload composition itself changes, bump the signature key
  (`content_signature_v2`, …) and add it to `signatureMetadataKeyByRecordTypeKey`.

## Error handling contract

- Format mismatch errors fail early; no silent skips for structurally invalid files.
- Partial state is only acceptable at import-batch level (`FAILED` status + error
  message); an interrupted run is repaired by re-running (fingerprint diff + embedding
  heal converge it).
- Identity-scheme mismatches fail fast with migration instructions (see messenger's
  v1/v2 guard) instead of silently duplicating history.

## Reference implementations

- `src/ingestion/obsidian/persistence.ts` — mirror source, unit-based chunk layers,
  attachments/media assets, file-based raw items.
- `src/ingestion/roam/persistence.ts` — mirror source, placeholder records for
  unresolved refs, single-export raw item.
- `src/ingestion/twitter/persistence.ts` — additive source, per-row chunking versions
  (documents vs DM transcripts), media from zip archives, identities/participants
  reconciled around the engine.
- `src/ingestion/facebook-messenger/persistence.ts` — additive source, transcript
  chunk owners fed by per-message records, tombstone continuity, identity v2.

Integration suites to mirror when adding a source:
`src/tests/{obsidian,roam,messenger}-incremental.integration.test.ts`,
`src/tests/twitter-persistence.integration.test.ts` (scratch-DB lifecycle via
`src/tests/support/scratch-database.ts`; cover initial import → no-op → drift →
convergence → heal at minimum, plus lossy-drop scenarios for additive sources).
