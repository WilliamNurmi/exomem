# Obsidian Retrieval Evaluation (Dev)

Known-answer eval harness for the Obsidian retrieval surface. Unlike the Messenger
harness (raw ANN over chunk embeddings), this one exercises the **real MCP
query services** (`createExomemQueryServices().search/get`), so passage
merging, mode fusion, filters, and record resolution are all part of what is
measured.

## How to run

1. Ensure the local model service is running (needed for semantic/hybrid):

```bash
pnpm embed:service
```

2. Run the eval:

```bash
pnpm ts:run src/scripts/eval-obsidian-retrieval.ts
```

Useful flags:

- `--mode=semantic|lexical|hybrid` — override the mode for all search queries
  (A/B the same set across modes; per-query `mode` in the file wins otherwise,
  falling back to the service default).
- `--category=exact_title` — run a single category.
- `--queries-file=<path>` / `--report-file=<path>` — override IO paths.
- `--top-k=<n>` — hits fetched per query (metrics use ranks up to 10).

## Artifacts

- Query set (local, gitignored):
  `local/eval/obsidian-retrieval-eval-queries.json`
  - Template: `src/scripts/obsidian-retrieval-eval-queries.example.json`
- Report (local, gitignored):
  `local/eval/obsidian-retrieval-eval-report.json`

## Query file contents

- `searchQueries[]` — `{id, category, text, queryInstruction?, mode?, filter?,
  expectedExternalIds}`. Expected ids are vault-relative note paths without
  `.md`; hits on `note_block` records count when the block's page matches.
  An empty `expectedExternalIds` marks a negative control. Categories in the
  curated set: `exact_title`, `alias`, `exact_phrase`, `daily_date` (date-only
  `occurredAt` filters), `semantic_hard` (paraphrases), `negative`.
- `lookupChecks[]` — get-by-external-ref checks covering `.md`-suffixed paths,
  nested paths, NFC-typed ids against NFD-stored ids, `Page#^anchor` block
  addresses, and bare anchors.
- `renderChecks[]` — get-view checks asserting nested-list lines render with
  canonical two-space indentation (`mustContainLines` are literal substrings
  of the rendered markdown).

All external-id comparisons NFC-normalize both sides (macOS stores file-path
derived ids in NFD).

## Metrics

Per category and overall (positives only): hit@1, hit@3, hit@10, MRR@10.
Negative controls report top-1 **cosine** similarity (the service's
`score.semantic` is `1/(1+distance)` and is converted back) against a
threshold calibrated for harrier-oss-v1-0.6b (0.55). Positive and negative
similarity distributions overlap, so treat that signal as a smoke alarm, not
a gate — the hard negative guarantee in hybrid mode is that unrelated queries
produce no pinned lexical match.

The eval set is a quality yardstick, not a unit-test suite: keep extending it
when new failure modes appear, and expect scores — not exact outputs — to be
the stable contract. A fixture-level smoke of the runner itself lives in the
normal test suite.

## Result history

Keep dated results next to the query set, outside the repository: numbers measured on
a personal vault describe that vault. What the history showed in general terms:

- Semantic-only search missed many exact-title, alias and exact-phrase queries, and
  short queries were crowded out by long chat transcripts from other sources.
- The hybrid default (semantic ANN fused with lexical tiers) fixed those categories
  without changing the hard semantic ones; part of the gain came from corpus fixes
  rather than fusion, which a semantic-only run on the rebuilt corpus separates out.
