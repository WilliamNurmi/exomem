# Messenger Chunking Spec (PoC v1)

Decision date: 2026-02-20.

## Objective

Chunk Messenger content in a way that preserves conversational context, remains deterministic, and supports efficient vector retrieval.

## Inputs and constraints

- Source content is highly conversational, short-turn, and bursty.
- Current ingestion scope is `inbox` + `e2ee_cutover` threads.
- Thread messages are exported across `message_N.json` files in reverse chronological buckets.
- We need per-chunk provenance back to source message keys.

## Best-practice basis

1. Retrieval systems are sensitive to chunk boundaries and passage length; smaller coherent passages are a strong baseline.
   - Lewis et al. (RAG): [arXiv:2005.11401](https://arxiv.org/abs/2005.11401)
2. Long contexts can hurt answer relevance if critical content is buried; retrieval should avoid oversized chunks.
   - Liu et al. (Lost in the Middle): [arXiv:2307.03172](https://arxiv.org/abs/2307.03172)
3. Practical vector retrieval systems generally benefit from overlap plus empirical tuning instead of one fixed chunk size.
   - pgvector ANN constraints and retrieval tradeoffs: [pgvector docs](https://github.com/pgvector/pgvector)

## Chunking contract

1. Deterministic ordering
- Messages are ordered oldest-to-newest before transcript chunking.
- Ordering metadata is retained (`message_file_index`, `message_index_in_file`, `source_order_key`).

2. Message-aware transcript construction
- Build one transcript per thread from normalized text turns:
  - `{speaker}: {text}`
- Skip empty-text turns in transcript body (still stored as canonical message records).
- Keep timestamps in metadata (`start_ms`/`end_ms` on chunks + per-source `occurred_at_iso`) instead of embedding them into chunk text.

3. Source-specific window chunking
- Disable per-message atomic chunks and generate overlapping window chunks.
- Default Messenger profile:
  - `window_200_100`
- The source of truth is `src/ingestion/chunking/profiles.ts`.

4. Overlap
- Overlap is token-targeted, using trailing turns from the previous chunk.
- Overlap is ~50% for all window profiles.

5. Provenance
- Every chunk stores:
  - profile key
  - first/last source message keys
  - message count
  - char offsets in transcript

6. Versioning and traceability
- Normalization and chunking versions are stored in metadata and used for idempotent versioning.
- When behavior changes, **bump the relevant stamps** so re-ingestion creates new `record_versions`:
  - `normalization_version` (e.g. `messenger_text_v1`): normalization and timestamp-derivation semantics.
  - `chunking_version`: chunk boundary behavior.
  - `token_counter_key`: token counting semantics.
  - `vectorization_version`: embedding preprocessing/normalization semantics.
- Raw and normalized text hashes are stored at message-version level.

## Token counting

PoC uses deterministic heuristic token estimation (`src/ingestion/shared/token-estimation.ts`) to avoid model-specific tokenizer coupling.

Future upgrade path:

- Swap in model-native tokenizer for exact token budgeting.
- Keep chunking contract and metadata schema unchanged.

## Retrieval implications

- Short profile improves pinpoint retrieval.
- Standard profile is default balance for latency/quality.
- Long profile helps when relevant context spans multiple turns.

At query time, the retrieval layer can select one or multiple profiles depending on recall/latency goals.
