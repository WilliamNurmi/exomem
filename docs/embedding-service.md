# Local Model Service (Python, OpenAI-compatible)

Exomem can call external embedding/reranking endpoints through OpenAI-compatible contracts.
This repository now includes a minimal Python service:

- package: `src/scripts/python/embedding-service`
- endpoint contract: `POST /v1/embeddings`
- endpoint contract: `POST /v1/rerank`

`/v1/rerank` is disabled by default (`RERANK_ENABLED=false`) and is currently meant only for explicit experiments (see `docs/retrieval-reranking.md`).

## Why this service

- lets ingestion run in Node while embedding runs in Python
- easy GPU usage via `sentence-transformers`/PyTorch
- keeps the ingestion adapter generic (`openai_compatible`)

## Quick start

Recommended mode split:

- `host-dev`: preferred path on macOS when you want host-native GPU or MPS use.
- `compose-local`: optional CPU-only convenience path behind
  `EXOMEM_STACK_EMBEDDINGS_CPU=true`.

### Host-native service

1. Install service dependencies:

```bash
pnpm embed:service:install
```

2. Start service:

```bash
pnpm embed:service
```

To enable the reranking endpoint, set `RERANK_ENABLED=true` in `.env` before starting the service.

In `compose-local`, the checked-in overlay defaults the local embeddings
endpoint to `http://127.0.0.1:8010/v1/embeddings`, so `pnpm embed:service`
will bind there automatically.

In a secondary git worktree, give the worktree `.env` its own
`EXOMEM_EMBEDDINGS_ENDPOINT` port (see `docs/setup.md`, "Worktrees").

3. Run ingestion against it:

```bash
pnpm ingest:messenger
```

Use the checked-in embedding batch/concurrency defaults unless you are
intentionally profiling a different machine. Messenger ingestion is
memory-sensitive on local MPS runs.

For known model names, ingest infers dimensions automatically. For custom models,
set `--embedding-dimensions=<n>` (or `EMBEDDING_DIMENSIONS`).

For defaults/options and env variables, use the generated reference:

- `docs/configuration.md` (generated from `config/parameter-registry.json`)

Canonical endpoint vars:

- `EXOMEM_EMBEDDINGS_ENDPOINT` for local service endpoint
- `EXTERNAL_EMBEDDINGS_ENDPOINT` for optional remote override during ingest
- `RERANK_ENDPOINT` for retrieval/eval scripts (default: `http://127.0.0.1:8000/v1/rerank`)
- Harrier query embeddings are instruction-formatted by the TypeScript query layer as `Instruct: ...\nQuery: ...`; document embeddings are sent as plain text.

`deterministic` backend is retained as test-only via
`--embedding-backend-type=deterministic`.

### Optional Compose CPU service

If you want a disposable CPU-only container instead of the host-native Python
service:

1. Set `EXOMEM_STACK_EMBEDDINGS_CPU=true` in `.env`.
2. Run `pnpm stack:up`.

That profile is convenience-only. It is not part of the required onboarding
happy path.

## Scaling notes

- Single instance: one process, one selected device (`auto` resolves to `cuda`/`mps`/`cpu`).
- Multi-CPU/GPU scale-out: run multiple service instances (for example one per GPU) and distribute requests across them.
- Tune ingestion pressure with:
  - `--embedding-batch-size`
  - `--embedding-concurrency`

## Profiling

### Python-side timings (per request)

For persistent embedding timings, set `EMBEDDING_PROFILE_MODE=all` in `.env`.
For a single run, this command tells the launcher to keep the shell override.

```bash
EXOMEM_DX_PRESERVE_ENV_KEYS=EMBEDDING_PROFILE_MODE EMBEDDING_PROFILE_MODE=all pnpm embed:service
```

The service logs one timing line per `/v1/embeddings` call, e.g.:

- `encode inputs=32 batch_size=32 device=mps encode_ms=... convert_ms=... total_ms=...`

For reranker timings, set `RERANK_PROFILE=true` in `.env` and restart the service.

### Ingestion-side timings (per thread)

Run Messenger ingest with:

```bash
pnpm ingest:messenger -- --profile=true
```

For iterative profiling runs on a single thread:

- `--thread-path-prefix=...`
- `--thread-limit=1`
- `--max-messages-per-thread=100`

If your source directory contains multiple Messenger metadata zips, select one explicitly:

- `--metadata-archive-path=...`
