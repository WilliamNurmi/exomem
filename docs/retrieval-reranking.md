# Retrieval + Reranking (Dev)

This repo implements a query-time retrieval + reranking stack under `src/retrieval/*`.
The initial focus is Messenger transcript chunks (`record_type_key='messenger_thread_transcript'`) but the module contracts are source-agnostic.

## Current status (2026-02-27)

Reranking is not part of the default retrieval path. The current default is ANN-only retrieval.

Why:

- local experiments did not show top-20 quality gains vs ANN baseline
- `MRR@10` and `nDCG@10` regressed under reranking
- query latency increased substantially
- failure analysis showed misses were mainly ordering/blending issues after candidate exposure

Use reranking only for explicit experiments (`--rerank` and `RERANK_ENABLED=true`).

## Pipeline overview

1) **Query embedding** via the existing vectorization stack (`inputKind: query`).
2) **Candidate retrieval** from PostgreSQL/pgvector (`chunk_embeddings` + `text_chunks` + record provenance).
3) Optional **multi-profile fusion** (Reciprocal Rank Fusion over multiple `profile_key` values).
4) Optional **cross-encoder reranking** (deterministic backend for tests, HTTP backend for real models).
5) **Score blending** (retrieval + rerank) with a conservative rank-aware weight ramp.

## Quickstart

Prereqs:

- Messenger ingestion + chunking/vectorization already ran for the embedding model you query.
- `chunk_embeddings` contains rows for the same `model_key` + `dimensions` you’ll use at query-time.
- Local model service running (`pnpm embed:service`), which serves both `/v1/embeddings` and `/v1/rerank`.

Interactive query (reranked, prints chunk text + score components):

```bash
pnpm ts:run src/scripts/eval-messenger-reranked-query.ts --query="your query here" --top-k=5
```

Evaluation (ANN-only vs reranked):

```bash
# ANN-only (baseline)
pnpm ts:run src/scripts/eval-messenger-retrieval.ts --include-all-profiles --top-k=20

# Retrieval + reranking (HTTP backend recommended for real quality iteration)
pnpm ts:run src/scripts/eval-messenger-retrieval.ts --rerank --include-all-profiles --top-k=20 \
  --candidate-limit=40 --per-profile-candidate-limit=20 --rerank-limit=40 \
  --rerank-backend-type=http --rerank-model-key="$RERANK_MODEL_NAME" --rerank-endpoint="$RERANK_ENDPOINT"
```

Experiment-wrapped run (captures inputs/outputs under `local/experiments/**`):

```bash
pnpm exp:run --experiment=rerank/messenger-cross-encoder-v1 --label=c40-r40 -- \
  ./dx ts-node src/scripts/eval-messenger-retrieval.ts --rerank --include-all-profiles --top-k=20 \
    --candidate-limit=40 --per-profile-candidate-limit=20 --rerank-limit=40 \
    --rerank-backend-type=http --rerank-model-key="$RERANK_MODEL_NAME" --rerank-endpoint="$RERANK_ENDPOINT"
```

## Config / env vars

### Embeddings

- `EMBEDDING_BACKEND_TYPE` (`openai_compatible` | `deterministic`)
- `EMBEDDING_MODEL_NAME`
- `EMBEDDING_DIMENSIONS` (required for unknown models)
- Query formatting is selected by model. Evaluation runs can supply `--query-instruction` to compare instructions.
- `EXTERNAL_EMBEDDINGS_ENDPOINT` / `EXOMEM_EMBEDDINGS_ENDPOINT` (OpenAI-compatible `/v1/embeddings`)
- `OPENAI_API_KEY`, `OPENAI_ORG_ID` (when using a remote OpenAI-compatible backend)

### Reranker

- `RERANK_MODEL_NAME`
- `RERANK_ENDPOINT` (HTTP backend; local default `http://127.0.0.1:8000/v1/rerank`)
- `RERANK_API_KEY` (optional bearer token)

## Tuning levers

- Candidate pool: `--candidate-limit`, `--per-profile-candidate-limit`
- Rerank cap: `--rerank-limit`
- Vector search: `--vector-search-mode=hnsw|exact`, `--hnsw-ef-search`
- Fusion: `--rrf-k`
- Score normalization: `--rerank-score-normalization`
- Blending: `--min-rerank-weight`, `--max-rerank-weight`

## HTTP reranker contract

The HTTP reranker provider expects:

- **Request**: `POST $RERANK_ENDPOINT` with JSON:
  - `model`: string
  - `query`: string
  - `documents`: string[]
- **Response**: JSON:
  - `data`: `{ index: number, score: number }[]` (exactly one row per document, indices must be `0..n-1`)

## Known limitations

- Messenger evaluation is primarily thread-level “known answer” (expected `thread_path` in top-K). Message-level pointers are supported when provided in the query set.
- `__all__` profile mode can be dominated by a single `profile_key`; prefer `__multi_profile__` when comparing multi-window retrieval.
- Reranker failure behavior:
  - interactive queries default fail-open (returns retrieval-only)
  - eval/strict mode fails fast
- No persistent caching is implemented yet; callers can precompute query embeddings and pass them via `SearchRequest.queryEmbedding` to avoid repeated embedding calls.

## Model selection (pragmatic defaults)

Pick models based on your iteration loop:

- **Embeddings**
  - fast/dev: `sentence-transformers/all-MiniLM-L6-v2` (384 dims)
  - default quality-focused: `microsoft/harrier-oss-v1-0.6b` (1024 dims)
  - larger experiments: Qwen3 embedding models (set dimensions explicitly if needed)
- **Reranker**
  - start with a small cross-encoder (e.g. `Qwen3-Reranker-0.6B`) for local iteration
  - scale up only after eval + latency budgets are stable

Fallback matrix:

- no HTTP reranker available → use deterministic reranker (`--rerank-backend-type=deterministic`) for smoke tests, or run ANN-only baseline (omit `--rerank`)
- reranker outage during interactive usage → retrieval-only (fail-open)
