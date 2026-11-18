# Experiment Tracking (Dev)

The goal of this convention is:

- Make every experiment run **uniquely identifiable**
- Make it trivial to **compare runs**
- Make it possible to **reproduce** a run later by knowing:
  - code (git SHA + optional diff)
  - data (DB + import batch identifiers + input checksums when available)
  - models (embedding + reranker identifiers)
  - parameters (CLI flags + relevant env)
  - dependency locks (pnpm/uv lock hashes)

## Convention

### 1) One run = one folder

All run artifacts go under `local/experiments/` (gitignored):

```
local/experiments/<area>/<NNN>-<experiment_slug>/
  input-manifest.json
  input-command.json
  input-command.sh
  input-env.json
  input-git_commit.txt
  input-git_branch.txt
  input-git_status.txt
  input-git_remotes.txt
  input-git_diff.patch                # only when dirty
  input-file_hashes.json
  input-database.before.json          # best-effort DB snapshot
  input-database.after.json           # best-effort DB snapshot
  input-database.*.error.txt          # if snapshot failed
  input-<snapshotted inputs>          # e.g. eval queries
  output-stdout.log
  output-stderr.log
  output-... (script-owned artifacts) # e.g. JSON eval reports
```

### 2) Experiment keys

An `experiment_key` should be stable, human-readable, and grouped by area:

- `retrieval/messenger-window-profiles`
- `retrieval/messenger-embedding-model-sweep`
- `rerank/messenger-cross-encoder-v1`

The experiment runner assigns the next numeric id per **area** for each run (regardless of key) and stores runs under:

- `local/experiments/retrieval/001-messenger-window-profiles/`

### 3) Run IDs

The folder name (`NNN-...`) is the primary run id within an area (e.g. `retrieval`). For extra uniqueness/debugging, the runner also records a `runUid` (timestamp + random) inside `input-manifest.json`.

### 4) Runtime contract (env vars)

When a run is started via the experiment runner script, it sets:

- `EXOMEM_EXPERIMENT_KEY`
- `EXOMEM_RUN_ID` (the numeric `NNN`)
- `EXOMEM_RUN_UID` (timestamp/random; not used in folder names)
- `EXOMEM_RUN_DIR`
- `EXOMEM_INPUTS_DIR` (points to the run dir)
- `EXOMEM_OUTPUTS_DIR` (points to the run dir)
- `EXOMEM_INPUT_FILE_PREFIX` (defaults to `input-`)
- `EXOMEM_OUTPUT_FILE_PREFIX` (defaults to `output-`)

The runner also writes `input-env.json`, which captures a sanitized subset of env vars
(`EXOMEM_*`, `EMBEDDING_*`, `RERANK_*`, `DATABASE_URL`, etc). Secrets are redacted.

Scripts should:

- Prefer `EXOMEM_OUTPUTS_DIR` for outputs when present (unless an explicit `--out` is passed).
- Include `EXOMEM_EXPERIMENT_KEY` / `EXOMEM_RUN_ID` in their output payloads when possible.
- Snapshot any **sensitive** or **mutable** input files (e.g. `local/eval/*.json`) into `EXOMEM_INPUTS_DIR` so future edits don’t change past runs.

### 5) Reproducibility checklist

For runs that should be reproducible later:

- Prefer a separate git worktree with its own databases, embeddings endpoint and `.env` (`docs/setup.md`, "Worktrees").
- Avoid running with a dirty working tree; if you do, make sure the run folder captured `git_diff.patch`.
- If changing dependencies, commit lockfile changes (`pnpm-lock.yaml`, and `src/scripts/python/embedding-service/uv.lock` when relevant).
- For data provenance, prefer recording:
  - `import_batches.id`
  - `import_batches.input_checksum`
  - `ingestion_runs.id`
- For ingestion provenance, `import_batches.metadata.provenance` now records git + runtime info at ingestion time (for new ingestions).

## Usage

Run an experiment-wrapped command:

```bash
pnpm exp:run --experiment=retrieval/messenger-window-profiles --label=topk20 -- \
  ./dx ts-node src/scripts/eval-messenger-retrieval.ts --include-all-profiles --top-k=20
```

Reranking eval (example):

```bash
pnpm exp:run --experiment=rerank/messenger-cross-encoder-v1 --label=c40-r40 -- \
  ./dx ts-node src/scripts/eval-messenger-retrieval.ts --rerank --include-all-profiles --top-k=20 \
    --candidate-limit=40 --per-profile-candidate-limit=20 --rerank-limit=40 \
    --rerank-backend-type=http --rerank-model-key="$RERANK_MODEL_NAME" --rerank-endpoint="$RERANK_ENDPOINT"
```

Then inspect outputs:

- Run folder path printed at the end of the run
- Evaluation report written to `${EXOMEM_OUTPUTS_DIR}` when supported by the script

## Comparing runs (quick and dirty)

If your script writes a JSON report per run, you can extract metrics with `jq` over the run folders. For Messenger retrieval eval (example):

```bash
jq -r '.profiles[] | [.profileKey, .metrics.recallAt10, .metrics.mrrAt10] | @tsv' \
  local/experiments/retrieval/*-messenger-window-profiles/output-messenger-retrieval-eval-report.json
```

For reranked eval (example):

```bash
jq -r '.profiles[] | [.profileKey, .metrics.ndcgAt10, .latencyStages.total.p50Ms, .latencyStages.total.p95Ms] | @tsv' \
  local/experiments/rerank/*-messenger-cross-encoder-v1/output-messenger-retrieval-rerank-eval-report.json
```

## Notes on “living” inputs

- Keep editable, “living” eval inputs under `local/eval/`.
- Treat `local/experiments/**` as append-only: never edit existing run inputs; instead run a new experiment (with a new numeric id).
- If you update a query set, bump its `version` and/or `generatedAt` fields so the change is explicit.
