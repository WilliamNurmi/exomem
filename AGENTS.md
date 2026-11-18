# Agent instructions

Exomem is a self-hosted memory service. It imports one person's online platform exports
(chats, notes, voice-memo transcripts etc), keeps them in PostgreSQL semanitcally queriable with pgvector,
and serves them to AI assistants over MCP. The project is early-stage with only few deployments on users' own
machines.

Before starting, read `README.md`, `prisma/schema.prisma` and the `docs/sources/<source>/`
notes of any source you touch. The [Privacy boundary](#privacy-boundary) applies to every change.

## Stack and layout

- TypeScript on Node (ts-node, pnpm), Prisma for database access
- Python with uv for the embedding service
- PostgreSQL 16 with pgvector

| Path | Holds |
| --- | --- |
| `src/ingestion` | One importer per source, on a shared sync engine |
| `src/query`, `src/retrieval` | Search, ranking and record reads |
| `src/mcp` | MCP server and tools |
| `src/scripts` | Entry points behind the `pnpm` scripts |
| `src/tests` | Unit tests (`node:test`) |
| `docs` | Documentation; `docs/sources/<source>/` describes each export format with invented examples |
| `data` | Raw exports, one folder per source. Never committed |
| `local` | Logs, link state, evaluation output. Never committed |
| `private` | The owner's plans, roadmap, notes and private extensions. Never committed |

## How code is written here

- Small functions with one job. When a block needs a comment to say what it does, make it a named helper instead.
- Fail early, with a message that says what is wrong and how to fix it, rather than catching an error and carrying on in an unknown state.
- For pontetially configurable values, start with a hardcoded value in the module that owns the behaviour. Add a public parameter the first time a supported workflow needs a different value. Name the workflow and explain what determines the choice. Only essential user configurations like machine's memory budget, an export's timezone, a service address or an owner-supplied credential can establish that need on the first deployment.
- Use an environment variable for a persistent setting and a CLI flag for a choice made per run. Define supported parameters once in `config/parameter-registry.json` with neutral defaults where applicable. Keep algorithm versions with their implementations and experiment controls with the experiment.
- Names say what a thing is (`recordingKey`, not `rk`).
- Comments explain why the code is the way it is. They never narrate the change that produced it (NO "added", "fixed", "now").
- Done means formatted, lint-clean and typechecked.
- Do restructuring and behaviour in separate steps: first move code around with behaviour and tests unchanged, then change behaviour on the new structure.
- Match the patterns of the surrounding code before introducing new ones.
- Be pragmatic. For now backward compatibility matters only for the local database and the published MCP tool contract (`docs/agent-interface-spec.md`). Test what is likely to break and expensive to debug, not every line.
- No Co-Authored-By or other agent or thread identifiers to commits or PRs.

TypeScript specifics:

- Treat data as immutable: `const`, `readonly`, and new values instead of edits in place. When a mutable variable really is the clearer option, give it a `mutating` name prefix and a comment that says why.
- Build collections with `map`, `filter`, `flatMap` and `reduce` rather than loops. A value that would be assembled step by step usually reads better as the result of a small named function.

Ingestion follows three rules: keep each export as received (raw first), derive versioned normalised records from it, and make every import repeatable, so a newer export or an improved importer can run over the same data again.

## Database

- Always read `prisma/schema.prisma` to understand the whole schema before making queries.
- Both table and column names use snake_case (and always lower case), while the code entities use UpperCamelCase (language dependent).
- Prisma transaction safety
  - `prisma.$transaction(async (tx) => ...)` is an interactive transaction. Prisma defaults this form to a 5000 ms timeout unless explicit `timeout` / `maxWait` options are provided.
  - Do not use interactive transactions with Prisma's default timeout for large batched inserts, deletes, or long sequential ORM loops.
  - `prisma.$transaction([op1, op2, ...])` can eagerly materialize all Prisma operation payloads up front. Avoid this form for very large batched writes if payload construction should stay bounded to one batch at a time.
  - Prefer the batch form for modest pure-database operation lists that do not require branching on intermediate results or transaction-local session state.
  - If an interactive transaction is required, or if lazy per-batch payload construction is important for memory usage, keep all non-database work outside it and set explicit `timeout` / `maxWait` values that match the workload.
- Query-layer soft-delete safety (`src/query`)
  - Use `src/query/soft-delete.ts` as the single source of truth for active visibility semantics.
  - Prisma ORM reads over soft-deletable roots must use central active builders (for example `activeRecordWhere()` or `activeRelationEndpointWhere()`).
  - Raw SQL in `src/query` must read soft-deletable entities through `active_*` views (for example `active_records`, `active_people`) rather than base tables.
  - Do not add inline `deletedAt: null` or `deleted_at IS NULL` predicates outside `src/query/soft-delete.ts`.
  - Example Prisma pattern: `prisma.record.findMany({ where: activeRecordWhere() })`
  - Example SQL pattern: `FROM active_records r JOIN active_sources s ON s.id = r.source_id`

## Working on a task

- Work locally on a branch/worktrees or directly on main depending on your working folder. Do not push without explicit request.
- You are the lead developer: carry a task through from feature request to working, checked, reviewed and commited code.
- Bother the user only with the most decision you can't make on their behalf (product direction, anything destructive or hard to undo, anything that touches personal data).
- Before writing new logic, find out how the codebase already does it: look for similar functions, types, helpers and conventions. Searching again is cheap; a second implementation of the same thing is not.
- Check your own work: run the relevant checks, and for a bug reproduce it before and after the fix. Say what you ran and what it showed.
- Keep a change focused on its task. Extracting small helpers in the code you touch is welcome.
- For a multi-step epic, write a plan from `docs/epic-plan-template.md` into `private/plans/`.

Commands run from the repository root; `pnpm` scripts load `.env` through the `./dx` launcher.

| Task | Command |
| --- | --- |
| Typecheck, lint, privacy check | `pnpm check:type`, `pnpm check:lint`, `pnpm check:privacy` |
| All checks, all tests | `pnpm check:build`, `pnpm check:test` |
| Regenerate config and source docs | `pnpm config:sync`, `pnpm sources:docs` |
| Run SQL | `pnpm db:query "SELECT * FROM people LIMIT 1;"` |
| Evaluate TypeScript | `pnpm ts:eval "console.log(require('@prisma/client') != null)"` |
| Private extensions | `pnpm ext`, `pnpm ext <command>`, `pnpm ext:check`, `pnpm ext:test` |

## Privacy boundary

This section is the most important rule in the file.
Exomem is developed next to real personal data: the exports, notes, database and plans of whoever runs it. This repository is public; but the data should be kept strictly private. 

### Zones

| Zone | Paths | In public git |
| --- | --- | --- |
| Personal data | `data/**` (raw exports), the database, `local/**` (logs, link state, evaluation artifacts) | never |
| Owner-only documents | `private/**` (plans, roadmap, working notes, the privacy denylist), `docs/dogfooding-log*.md` | never |
| Machine configuration | `.env*` except `.env.example`, `config/remote-exposure*.json`, `output/` | never |
| Public | everything else | yes |

`.gitignore` enforces the zones. Never use `git add -f` on an ignored path, and never weaken an ignore rule to get a file in.

### Privacy Rules

1. Nothing from a private zone, the database or a real export is copied into a tracked file, a commit message or a pull request: no names, handles, emails, phone numbers, ids, note or chat titles, folder names, message or note text, search queries, dates of personal events, archive statistics, hostnames or absolute home paths.
2. Fixtures, examples and docs use invented content. Reuse the synthetic cast of the demo workspace (`src/demo/corpus.ts`: Robin Halden, Maya Lindqvist, Jonas Berg, Priya Natarajan) or neutral placeholders (`Alex Example`, `example.com`, `/Users/tester`, patterned ids such as `10000000000101`, round timestamps).
3. When a bug only reproduces on real data, reduce it to a minimal invented case with the same shape. Never paste the real record, not even temporarily.
4. Keep the rationale, drop the anecdote: comments explain why the code behaves as it does, not which recording, note or date exposed the problem. Dated incident notes and real record ids belong in `private/`.
5. Owner-specific values are configuration: names, vault folders, languages and schedules go to `.env` through `config/parameter-registry.json`, with neutral defaults. Owner-specific logic is a private extension (see [General functionality vs personal customisation](#general-functionality-vs-personal-customisation)).
6. Tracked files never link into `private/`, `local/` or `data/`, and never depend on a file there existing. The exceptions are the documented optional hooks, which name a path and its purpose but nothing of its content: `private/extensions/`, `private/pi-denylist.txt`, `private/plugin-release-blockers.txt`, and the default paths of local evaluation files under `local/eval/`.
7. Before every commit run `pnpm check:privacy` (also part of `pnpm check:build`) and read the staged diff for personal details. Keep `private/pi-denylist.txt` current with the real names, handles and hostnames the check should refuse; `pnpm check:privacy --database-names` adds the full names of the people in your own Exomem database. `git config core.hooksPath .githooks` makes the check a pre-commit hook.
8. In every review, human or agent, "is any of this real?" is a review item of its own.
9. If something personal was committed, stop: do not push, amend the commit. If it was already pushed, tell the repository owner at once; removing it takes a history rewrite. You are not in training, there is no reason to hide mistakes.

### Adding or changing a source

1. Put the real export under `data/<source>/`. It is ignored and stays on the machine.
2. Describe the export in `docs/sources/<source>/<source>.md` with sanitised examples: keep the structure, key names and value types, and replace every value (people with the demo cast, ids with patterned dummies, timestamps with round invented ones, free text with invented sentences or `…`). Leave out counts and date ranges of the real archive; they fingerprint the account.
3. Register the source in `src/sources/registry.ts` and run `pnpm sources:docs`.
4. Write fixtures by hand from the format notes, not by trimming the real export. Add a slice to `src/demo/corpus/` when the source should appear in the demo workspace.
5. Follow `docs/ingestion-interface.md` for the ingester itself.

## General functionality vs personal customisation

Exomem is general-purpose; each user runs it against their own life. Before adding a feature, decide which of the two it is. `docs/extensions.md` is the full guide; the short form:

| Question (stop at the first yes) | Where it goes |
| --- | --- |
| Would someone with a different life, tools and language use it unchanged? | Tracked source |
| Would they use it once a few values are theirs? | Tracked source + parameters in `config/parameter-registry.json` with neutral defaults |
| Does the logic itself encode one person's conventions (note layout, categories, routines, wording, glue for their other tools)? | Private extension in `private/extensions/<name>/` |
| Is it tooling for one maintainer's working process? | Private extension |

When in doubt, start as an extension: promoting later is cheap, un-publishing is not.

Extension Rules:

1. Extensions import public modules. Tracked code never imports from `private/` and never names a specific extension; `src/extensions/manifest.ts` is the only seam.
2. Every public command, check and test passes on a clone without `private/`.
3. When a change to public code breaks an extension (`pnpm ext:check`, `pnpm ext:test`, both part of the standard checks), fix the extension in the same sitting, and keep its details out of the commit message.
4. If an extension needs public code to behave differently, add a generic, documented extension point to the public code first, as its own change.
5. To promote an extension: neutral naming, personal values turned into parameters, invented fixtures, then move it into `src/` as a separate change.
