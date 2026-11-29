# Exomem

This project is building a personal, self hosted exomemory service, enabling users and their agents to collect, take custody of, normalise, index and access all of their content across almost all social media, chat and note taking services.

The project is in an early alpha stage.

## Vision

The long term vision is to allow users to break their data free from the internet's walled gardens and empower them with personal custody, fluid access to data across organisation boundaries.

### Use cases

For example, the project aims to enable personal AI assistant use cases like

- _"What predictions did Priya make about AI some 2-5 years ago?"_
  - Chat history across platforms, friend-metadata, time based filtering and semantic search
  - Or alternatively based on voice recordings, STT, with speaker diarisation and timestamped transcription
- _"Reconstruct the playlist we were listening to with Maya and Jonas on our trip to Lisbon"_
  - Integrate and query listening / Shazam history based on who was there, location, time and event context
  - Eventually, allows for fine-grained sharing of selected memories with family and friends
- _"Please create an interactive VR re-make of the first evening. We are all here and want to relive it."_
  - Images and music history information integration into VR experience
- _"Based on my personal notes over the past few years, what realisations might I do well to recall just now wrt to this-or-that-problem?"_
  - Personalised therapy based on long textual or recording contexts
- _"Please assume the character and role my therapist had back in 2016, I want to resume the conversation we had on the first session where we talked about..."_
  - Calendar and recording history, personal notes, long textual / audio context understanding
- _"Please create a single chat interface with all my chat history with Maya from all the apps we have interacted with. Please make it into an app on my homescreen and have it send messages to her Whatsapp."_
  - Person recognition and matching across platform. Eventual two way integration with social media platforms.
- _"I'm leaving my job, please separate my work account data from my personal data"_
  - Ability to support and separate different user profiles
- _"Please share my listening history with Jonas for the times when we've been co-located"_
  - Selective sharing of shared memories
- _"Hey Exomem, when was it?"_
  - Auto-recall mid-conversation, based cached last minute of audio before the wake word
- _"Let's create a cute Valentine's day video for my girlfriend, telling the story of how we met based on our first half a year of messages and memories together. As for music, pick some defining track that we used to listen to together at the time."_


## Getting started

The quickest route is the `setup` skill of the [Exomemory plugin](https://github.com/WilliamNurmi/exomemory-plugin): in Claude Code or Codex it installs Exomem, walks you through requesting your exports, imports them and connects your assistants.

To do it by hand, follow [Quick Start](#quick-start-fresh-clone-compose-local) below, then `docs/sources.md` for the exports.

## What works today

- **Sources**: importers for Facebook Messenger, Instagram direct messages, Twitter/X, Roam Research, Obsidian (incremental vault sync), WhatsApp (local iPhone backups and individual chat exports), and Apple Messages (macOS snapshots with media), plus MVP importers for Telegram, Apple Notes and Notion.
  - Apple Voice Memos imports original audio and Apple transcripts from a synced Mac library. An optional on-device Apple Dictation helper can fill in missing transcripts (`docs/sources/apple-voice-memos/apple-voice-memos.md`).
  - Other voice recordings can be imported from external transcript artifacts (`docs/sources/recordings/recordings.md`).
  - Exports are stored as-is, then normalised into versioned record records, chunked and embedded.
  - `docs/sources.md` lists every source with its export playbook;
  - `pnpm sources:status` shows what is on this machine.
- **Listening history**: import Apple Music history with `pnpm ingest:apple-music`, Spotify plays with `pnpm ingest:spotify`, or Last.fm scrobbles with `pnpm ingest:lastfm` and browse them by time, track, artist or show.
- **Retrieval**: hybrid search over pgvector, semantic ANN fused with lexical tiers (`docs/retrieval-reranking.md`).
- **Assistant access**
  - **An MCP server** for agents like ChatGPT, Claude, codex, claude code, or Hermes, over HTTP or stdio, with `search`, `get`, `expand`, `list_collections`, `list_records` and `resolve_person` (`docs/agent-interface-spec.md`, `docs/mcp-http.md`).
  - **Exomemory plugin**: installable in ChatGPT, Codex, Claude and Claude Code.
    - Custom MCP install allows pointing the plugin directly to your private exomem backend
    - When installed via directory, the plugin talks to the exomem.io relay, which forwards each request to the Exomem running on your own computer over an outbound link (`docs/link.md`, `plugins/`).

## Your data stays on your machine

Exomem is built around personal data, so the repository keeps a hard line between code and data:

| Path | Holds | In git |
| --- | --- | --- |
| `data/` | Raw exports. Only `data/README.md` and the empty per-source folders are tracked | ignored |
| `local/` | Logs, link state, evaluation artifacts | ignored |
| `private/` | Your own customisation, development plans and private extensions | ignored |
| `.env`, `.env.demo`, `config/remote-exposure*.json` | Machine configuration and secrets | ignored |

Everything tracked must be free of personal information: tests, docs and examples use invented people and content. `AGENTS.md` ("Privacy boundary") has the rules for contributors and coding agents, and `pnpm check:privacy` scans the tracked files before you commit.

Code that only fits your own life (your note layouts, your routines, glue for your other tools) goes into a private extension under `private/extensions/` instead of the tracked source: it builds on the public code, gets its own `pnpm ext <command>`, and is typechecked and tested with everything else. `docs/extensions.md` explains how, and how to tell general functionality from personal customisation.

## Roadmap

A roughly prioritised list of what is done and what comes next.

### Done so far

- [x] Raw-first ingestion into versioned, normalised records, on a unified incremental engine shared by all sources
- [x] Importers: Facebook Messenger, Twitter/X, Roam Research, Obsidian, personal voice recordings
- [x] Reusable chunking and vectorisation foundation, with windowed chunking for note graphs
- [x] Hybrid retrieval (semantic + lexical); reranking evaluated and disabled by default
- [x] MCP query interface (stdio and Streamable HTTP) with payload budgets and deduplication
- [x] Soft-delete safe query layer
- [x] One-liner setup with Docker Compose
- [x] Exomemory plugin for the ChatGPT and Claude directories, the exomem.io relay, a synthetic demo workspace

### Sources

- [x] Spotify play history (Extended Streaming History and Account Data exports, including podcast and video plays)
- [x] Location Log GPS history from JSON and GPX tracks (`pnpm ingest:location`)
- [x] Google Maps Timeline GPS points from Android, iPhone and legacy Takeout JSON (`pnpm ingest:google-maps`)
- [x] Instagram direct messages from Meta JSON exports (`pnpm ingest:instagram`)
- [x] Apple Messages from macOS snapshots, with contact labels, attachments, replies and tapbacks (`pnpm export:apple-messages`, `pnpm ingest:apple-messages`)
- [x] Apple Voice Memos from a copied macOS library (`pnpm ingest:apple-voice-memos`)
- [~] Apple Notes, MVP importer for Markdown exports (`pnpm ingest:apple-notes`), dogfooding and possible reading the Notes database directly still open
- [~] Notion: MVP importer for the Markdown & CSV export (`pnpm ingest:notion`), dogfooding, database CSVs and the API still todo
- [ ] Discord
- [ ] Telegram
  - MVP importer for the Telegram Desktop JSON export (`pnpm ingest:telegram`)
  - Proper full account import with media and tests still open
- [~] WhatsApp (`pnpm ingest:whatsapp`, `docs/sources/whatsapp/whatsapp.md`) from
  - [x] in-app chat text exports
  - [x] local iPhone backup export and ingestion, plus iOS and Android text exports
  - [ ] Android device backup ingestion remains open
- [x] Apple Music play history from Apple Media Services account exports and local Music library play counters
- [x] Last.fm scrobble history from Last.fm Stats JSON and CSV datasets


### Setup
- [x] MVP setup skill for agentic assistants (untested)
- [ ] Polished AI-assisted export, setup and ingestion for the top sources
  - Make it maximally autonomous, so that an assistant with email and a browser can do the exports with minimal user involvement (a one-time login to each source platform)
- [ ] End-to-end dogfooding of the setup skill: on Windows, from scratch on a Mac, and with someone else
- [ ] Receipts mode & X.com app
  - "When did I first say/notice/predict X?" — a first-class workflow that returns dated excerpts, source links, and a share-ready card/thread
  - X.com app, with exomem.io & x.com account linkage
  - ability to tap into one's own Exomem via an X mention

### Features


- [ ] Live, continuous source digestion
  - Hypothesis: a simulated or connected phone and/or browser with all of the user's platforms connected, and an agentic process triggering on notifications
- [ ] Universal messaging app
- [ ] (Apple) Photos
  - [ ] MVP: the record body is the photo's searchable text (caption, OCR, face names), with people and location metadata ingested, and the image itself is served through the `exomem://asset` resource and `get` thumbnails (see `docs/agent-interface-spec.md`, Resources)
  - [ ] Native image & text embedding search


### Runners up

Ideas

- [ ] Opinionated MCP prompts, such as build-topic-timeline or brief-me-on-person
- [ ] Graph-aware Roam/Obsidian lenses: first-class workflows for "pages referencing X", "backlinks around X", "decision lineage", and "same-day / adjacent-day context". The graph is already in the DB; search is just underusing it
- [ ] Salience extraction: tag records as predictions, decisions, questions, lessons and follow-ups, and rank tagged content above untagged
- [ ] Share-safe redaction: one-click anonymisation of names, nicknames, handles, thread titles and sensitive snippets for public sharing
- [ ] Web UI / Memory Explorer

Data architecture / algorithmic improvements

- [ ] Hybrid search (semantic + BM25)
- [ ] Aliases / nicknames
- [ ] Temporal/event clustering: query and group hits into episodes instead of isolated passages
- [ ] Proper support for multiple window sizes at query time (revisit reranking, or a lighter approach for normalising scores across window sizes)
- [ ] Note-block retrieval attribution: `note_block` records own no chunks (all note text is chunked on the owning page), so `filter.recordTypeKeys=["note_block"]` legitimately matches nothing and blocks never surface as search hits, even when one contains the queried text verbatim; attribute page-chunk hits back to their source blocks via `text_chunk_sources` (or give blocks their own chunks)
- [ ] Resolve alias-duplicated text to its source in retrieval: vaults using full-block-duplication aliases make referrers outrank sources; down-weight alias-text matches or resolve them to the link-target record before ranking
- [ ] Derive searchable chunk types from the data, not the view registry: a new source's chunks are silently unsearchable until someone registers a view mapping; derive search-candidate chunk types from the DB, or fail `capabilities` when an active record type has no view mapping
- [ ] Fix voice-passage orienting labels: transcript chunk anchors carry audio-offset milliseconds in `startMs`/`endMs`; the search orienting label reads them as epoch timestamps and returns `1970-01-01` instead of the recording's `occurredAt` date
- [ ] Readable `[m:ss]` offsets in transcript rendered views: `get` reconstructs transcript chunks with raw `[startMs-endMs]` spans while `body_text` carries `[m:ss]` (Twitter DM transcripts share this)
- [ ] Normalise transcript language metadata at ingest: artifacts can carry `language: "auto"` (the request setting, not a language), which flows into `record_versions.language_code`; normalise it to null
- [ ] Prefer wall-clock `occurredAt` when a recording's container time is end-anchored: container `creation_time` is usually the recording start but sometimes its end; candidates and `occurred_at_source` are already stored per record
- [ ] Lexical robustness (token-level scoring, query relaxation, near-exact pinning): the lexical leg is phrase-brittle, so a short phrase can score well on its own yet contribute nothing inside a longer query, and inflected word forms defeat it; per-token scoring or query relaxation would keep partial lexical signal for brand names and rare terms
- [ ] Near-exact titles inside questions (one substituted word) do not pin, so the titled page can lose to pages merely citing it; needs a fuzzy or token-level title tier

### Out of Scope

The following are out of the current stage (mostly listed for over eager AIs):

- access control
  - the PoC is built as a single-user framework to be used on a secure laptop
  - multi-user / household data sharing
    - a single user's data will contain metadata/links to multiple people though, so people entities tracked across data sources are in scope
- data deletion / deletion propagation (other than basic `deletedAt` timestamping)
- many or most other things; if you come across something that should be outscoped, ask

## Development

### Prerequisites

- Node.js 22
- [pnpm](https://pnpm.io/) package manager (`pnpm >=10.16.0`; `corepack enable` is the simplest path)
- Docker Desktop / Docker Engine with Docker Compose for the default `compose-local` path
- [direnv](https://direnv.net/) (optional)
- Postgres 16 + below extensions for `host-dev`
  - **pgvector** – vector similarity search / embeddings.
  - **PostGIS** – geospatial types & indexes (out of PoC scope)
  - **ParadeDB** pg_search - for fuzzy text search, out of PoC scope

The default onboarding flow no longer requires host Postgres tooling. The
Compose stack owns local PostgreSQL for fresh clones, while the MCP server and
application scripts remain host-native.

Dependency resolution is configured with a 7-day cooldown in pnpm and in the
repo-managed uv commands. Fresh upgrades therefore skip package releases
published within the last week, unless you explicitly opt out of that policy.

### Quick Start: Fresh Clone (`compose-local`)

```bash
pnpm project:setup
pnpm project:doctor
pnpm project:smoke
```

That flow will:

- create `.env` from the checked-in compose-local overlay when no `.env` exists
- install dependencies
- start Docker Compose Postgres on `127.0.0.1:55432`
- create the primary + shadow DBs and enable `vector`
- generate Prisma client and apply migrations
- run the doctor checks

```bash
pnpm stack:status
pnpm stack:logs
pnpm stack:down
```

The MCP server stays host-native:

```bash
pnpm mcp:stdio
```

### Maintainer Path (`host-dev`)

Use this when you want the primary checkout itself to stay on local PostgreSQL
16, or when you want to bootstrap a checkout directly into host-dev:

```bash
pnpm project:setup:host-dev
```

`host-dev` preserves the existing host-native setup scripts. A secondary git
worktree is set up in host-dev mode, from its own `.env` with databases, data
directory and embeddings endpoint that differ from the primary checkout.

More setup details live in `docs/setup.md`.


### Prisma workflow and migrations

Use Prisma as the single source of truth for database structure.

#### Naming and schema conventions

- Keep Prisma model and field names in camelCase.
- Keep Postgres table and column names in snake_case using `@@map` and `@map`.
- Keep schema in `prisma/schema.prisma` and versioned SQL migrations in `prisma/migrations`.

#### Local development workflow

1. Edit `prisma/schema.prisma`.
2. Validate schema:

```bash
pnpm db:validate
```

3. Create and apply a migration locally:

```bash
pnpm db:migrate:dev -- <descriptive_name>
```

4. Generate Prisma client:

```bash
pnpm db:generate
```

5. Commit all related changes together:
   `prisma/schema.prisma`, `prisma/migrations/<timestamp>_<name>/migration.sql`, and `prisma/migrations/migration_lock.toml` (if changed).

#### Deployment workflow

- Do not use `migrate dev` in CI.
- Apply already-committed migrations only:

```bash
pnpm db:migrate:deploy
```

#### Shadow database setup

Prisma Migrate uses a shadow DB for diffing.

- In `compose-local`, setup creates both DBs automatically.
- In `host-dev`, configure once:

```bash
# .env
DATABASE_URL="postgresql://exomem@localhost:5432/exomem"
SHADOW_DATABASE_URL="postgresql://exomem@localhost:5432/exomem_shadow"
```

Create the shadow database once:

```bash
createdb -O exomem exomem_shadow
```

#### Common migration errors and fixes

- `P3014` (permission denied to create database):
  - Ensure `SHADOW_DATABASE_URL` is set and points to an existing DB.
  - Ensure the app role can connect to that shadow DB.
- `P3005` (database schema is not empty on first migration):
  - Baseline existing schema before adopting Prisma migrations, or
  - Reset/drop old PoC tables and apply migrations from clean state.

### Local model service

Host-native embeddings remain the recommended macOS path. In `compose-local`,
the checked-in overlay points local model traffic at port `8010`.

For GPU-backed embeddings, start the bundled Python service:

```bash
pnpm embed:service:install
pnpm embed:service
```

Optional Compose CPU embeddings are available by setting
`EXOMEM_STACK_EMBEDDINGS_CPU=true` in `.env` and then running `pnpm stack:up`.

Reranking is disabled by default (`RERANK_ENABLED=false`).
Decision rationale (local retrieval experiments and their failure analysis):

- reranking did not improve top-20 recall on the target profiles vs ANN baseline
- ranking quality dropped (`MRR@10`/`nDCG@10`) while latency increased by orders of magnitude
- dominant misses were downstream ordering/blending, not candidate exposure

Current default strategy is ANN-first retrieval. Use reranking only as an explicit experiment.

Then run Messenger ingestion with:

```bash
pnpm ingest:messenger
```

Run Roam ingestion with:

```bash
pnpm ingest:roam
```

### Configuration Parameters Convention

Runtime parameters are defined in one canonical place:

- `config/parameter-registry.json` is the source of truth for:
  - CLI flags
  - environment variable names
  - types
  - defaults
  - enum/options
  - notes (for example `secret`, `test-only`)
- Scripts should resolve configuration from this registry (instead of duplicating hardcoded defaults in script bodies).
- Security-sensitive values may intentionally have no default and should fail fast when missing.
- Shared parameter convention:
  - Define cross-target parameters once in `sharedParameters`.
  - Reference shared entries from targets via `shared` (instead of duplicating defaults/options per script).
- Registry targets:
  - `workspace_env`: infra env vars (`EXOMEM_SETUP_MODE`, `DATABASE_URL`, `SHADOW_DATABASE_URL`, `DATA_DIR`, `EXOMEM_STACK_EMBEDDINGS_CPU`)
  - `messenger_ingest`: ingest CLI/env parameters
  - `embedding_service`: Python service env parameters

Generated artifacts:

```bash
pnpm config:sync
```

- `docs/configuration.md` (human-readable parameter reference)
- `.env.example` (starter env file)

Full embedding-service notes: `docs/embedding-service.md`.
Generated parameter reference: `docs/configuration.md`.
Retrieval + reranking notes: `docs/retrieval-reranking.md`.
Messenger retrieval eval harness: `docs/messenger-retrieval-evaluation.md`.

Endpoint naming convention:

- `EXOMEM_EMBEDDINGS_ENDPOINT`: local Exomem model service endpoint (also used by `pnpm embed:service` for bind host/port parsing).
- `EXTERNAL_EMBEDDINGS_ENDPOINT`: optional remote endpoint override for ingestion.
- `RERANK_ENDPOINT`: reranker endpoint for retrieval eval scripts (used when reranking is explicitly enabled).

The registry describes operator settings. Each importer owns its version stamps,
chunk profiles and rendering limits. The `deterministic`
backend remains available for test-only runs via
`--embedding-backend-type=deterministic`.

`EMBEDDING_MODEL_NAME` is shared by `pnpm embed:service` and
`pnpm ingest:messenger`. Ingest infers dimensions for known models (for example
Qwen3 4B/8B); for custom models set `EMBEDDING_DIMENSIONS` or
`--embedding-dimensions=<n>`.

