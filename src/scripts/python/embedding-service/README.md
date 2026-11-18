# Exomem Embedding Service

OpenAI-compatible model service for Exomem retrieval pipelines.

## Endpoints

- `GET /healthz`
- `GET /v1/models`
- `POST /v1/embeddings`
- `POST /v1/rerank`

`/v1/rerank` is disabled by default. Enable it with `RERANK_ENABLED=true`.

## Setup

From repository root:

```bash
pnpm embed:service:install
```

### GPU note (recommended)

`sentence-transformers` pulls `torch`, but for best GPU performance install the correct
PyTorch build for your CUDA/ROCm setup.

Example (CUDA 12.4, adjust for your environment):

```bash
direnv exec . uv pip install --project src/scripts/python/embedding-service --upgrade torch --index-url https://download.pytorch.org/whl/cu124
```

## Run

```bash
pnpm embed:service
```

To enable reranking endpoint + model loading:

```bash
RERANK_ENABLED=true pnpm embed:service
```

## Environment variables

Environment variables, defaults, and options are centrally defined in:

- `config/parameter-registry.json` (source of truth)
- `docs/configuration.md` (generated reference)

Endpoint convention:

- `EXOMEM_EMBEDDINGS_ENDPOINT` controls the local bind endpoint for `pnpm embed:service`.
- `EXTERNAL_EMBEDDINGS_ENDPOINT` is a separate optional ingest override for remote providers.
- `RERANK_ENDPOINT` defaults to `http://127.0.0.1:8000/v1/rerank` for local eval scripts.

Refresh generated docs and `.env.example`:

```bash
pnpm config:sync
```

## Example request

```bash
curl -sS http://127.0.0.1:8000/v1/embeddings \
  -H 'content-type: application/json' \
  -d '{
    "model": "microsoft/harrier-oss-v1-0.6b",
    "input": ["hello world", "second text"]
  }'
```

```bash
curl -sS http://127.0.0.1:8000/v1/rerank \
  -H 'content-type: application/json' \
  -d '{
    "model": "Qwen/Qwen3-Reranker-0.6B",
    "query": "messages about traveling to Rome",
    "documents": [
      "Let us book flights for Rome in June.",
      "I changed my phone charger."
    ]
  }'
```

## Use with Messenger ingestion

```bash
pnpm ingest:messenger
```

Use the checked-in embedding batch/concurrency defaults unless you are
intentionally profiling a different machine. Messenger ingestion is
memory-sensitive on local MPS runs.

For known model names, ingest infers dimensions automatically. For custom models,
set `--embedding-dimensions=<n>` (or `EMBEDDING_DIMENSIONS`).

Harrier retrieval queries should be formatted as `Instruct: ...\nQuery: ...`.
The TypeScript query and eval layers do this before calling `/v1/embeddings`;
document ingestion sends plain text.

`pnpm ingest:messenger` defaults to `openai_compatible` and
`http://127.0.0.1:8000/v1/embeddings`. Use
`--embedding-backend-type=deterministic` only for test runs.
