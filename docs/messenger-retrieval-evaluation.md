# Messenger Retrieval Evaluation (Dev)

This doc captures the current dev evaluation harness + the latest snapshot metrics for Messenger chunk retrieval across window profiles.

Status note (2026-02-27): ANN-only is the default/recommended baseline. Reranking is experimental and opt-in.

## How to run

1) Ensure the local model service is running (serves both embeddings and reranking):

```bash
pnpm embed:service
```

2) Run ANN-only evaluation:

```bash
pnpm ts:run src/scripts/eval-messenger-retrieval.ts --include-all-profiles --top-k=20
```

For instruction-tuned embedding models such as Harrier, the eval script applies
the default Messenger retrieval instruction to query embeddings. Override it
with `--query-instruction=<text>` when testing a different retrieval task.

3) Run retrieval + reranking evaluation:

```bash
# Deterministic reranker (fast smoke test; not quality-representative)
pnpm ts:run src/scripts/eval-messenger-retrieval.ts --rerank --include-all-profiles --top-k=20 --rerank-backend-type=deterministic

# HTTP reranker backend (recommended for real quality iteration)
RERANK_ENABLED=true \
pnpm ts:run src/scripts/eval-messenger-retrieval.ts --rerank --include-all-profiles --top-k=20 \\
  --candidate-limit=40 --per-profile-candidate-limit=20 --rerank-limit=40 \\
  --rerank-backend-type=http --rerank-model-key="$RERANK_MODEL_NAME" --rerank-endpoint="$RERANK_ENDPOINT"
```

3) Ad-hoc query inspection (prints top chunks):

```bash
pnpm ts:run src/scripts/eval-messenger-query.ts --query="your query here" --top-k=3

# Reranked inspection (prints chunk text + blended score components)
pnpm ts:run src/scripts/eval-messenger-reranked-query.ts --query="your query here" --top-k=3
```

Artifacts:

- Query set (local, gitignored): `local/eval/messenger-retrieval-eval-queries.json`
  - Template: `src/scripts/messenger-retrieval-eval-queries.example.json`
- Output report (local, gitignored):
  - ANN-only: `local/eval/messenger-retrieval-eval-report.json`
  - Reranked: `local/eval/messenger-retrieval-rerank-eval-report.json`

## Latest snapshot

Snapshot date: 2026-02-20.

Model/backend:

- `openai_compatible` → local embedding service
- model: `sentence-transformers/all-MiniLM-L6-v2` (384 dims, L2-normalized)

Evaluation notes:

- Queries are “known-answer” at the **thread level** (expected hit = correct Messenger `thread_path` appears in top-K).
- Negative control “false positive” is thresholded on top-1 similarity; treat it as a coarse sanity signal, not a hard gate.

### Results summary (topK=20)

From `local/eval/messenger-retrieval-eval-report.json`:

- `window_200_100`: best overall balance for a single default window
- `window_400_200`: lower recall@10 but lower negative-control false positives

Recommended dev default for single-profile retrieval:

- `window_200_100` (then optionally expand to multi-profile retrieval if recall is insufficient)

## Reranking notes

When `--rerank` is enabled, the report will include:

- per-stage latency percentiles (`latencyStages.embedding/retrieval/rerank/total`)
- additional “combined” modes when `--include-all-profiles` is set:
  - `__all__`: no `profile_key` filter (can be dominated by one profile)
  - `__multi_profile__`: fetch candidates per profile and fuse via Reciprocal Rank Fusion before reranking

## Follow-ups if quality is not “good enough”

- If you want cross-lingual queries (e.g. English queries over chats in another language), switch to a multilingual embedding model and re-ingest.
- If you want fast multi-profile retrieval without full scans, consider denormalizing `profile_key` into a typed column in `chunk_embeddings` and adding partial ANN indexes per active profile/model.
