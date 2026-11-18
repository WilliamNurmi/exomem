# Setup Modes

Exomem now supports two explicit setup modes. The active mode is recorded in
`.env` via `EXOMEM_SETUP_MODE`.

## Fresh Clone: `compose-local`

Use this for the default onboarding flow:

```bash
pnpm project:setup
```

What it does:

- creates `.env` only when the file does not already exist
- applies the checked-in `config/setup/compose-local.env` overlay
- installs dependencies
- starts Docker Compose Postgres on `127.0.0.1:55432`
- creates the primary + shadow DBs and enables `vector`
- runs `prisma generate` + `prisma migrate deploy`

Follow-up commands:

```bash
pnpm project:doctor
pnpm project:smoke
pnpm stack:status
pnpm stack:logs
pnpm stack:down
```

Guardrails:

- Compose stack commands refuse to run in secondary git worktrees.
- `project:setup` validates an existing `.env` instead of silently rewriting it.
- MCP remains host-native via `pnpm mcp:stdio`.

Optional CPU embeddings:

1. Set `EXOMEM_STACK_EMBEDDINGS_CPU=true` in `.env`.
2. Run `pnpm stack:up`.

That starts the bundled Python embedding service in Docker on
`http://127.0.0.1:8010/v1/embeddings`.

## Maintainer Flow: `host-dev`

Use this when you already have local PostgreSQL 16 tooling or work in several
git worktrees:

```bash
pnpm project:setup:host-dev
```

Host-dev keeps the existing model:

- host-native PostgreSQL
- host-native setup-db script
- optional `direnv` integration

`src/scripts/setup-db.sh` remains the host-dev database bootstrap entrypoint.

## Worktrees

Secondary git worktrees are host-dev only, and `project:setup` refuses one that
has no `.env` of its own. Give each worktree a `.env` with
`EXOMEM_SETUP_MODE=host-dev` and its own `DATABASE_URL`, `SHADOW_DATABASE_URL`,
`DATA_DIR` and `EXOMEM_EMBEDDINGS_ENDPOINT` port, then run
`pnpm project:setup:host-dev` in it. Tooling that automates this belongs in a
private extension (`docs/extensions.md`).

The primary checkout may stay on `compose-local` while secondary worktrees use
host-native PostgreSQL.

## Optional `direnv`

`direnv` is no longer required for normal command execution. The `dx` launcher
loads `.env` directly and keeps repo-local binaries on `PATH`.

If you already use `direnv`, `.envrc` still works for interactive shells.
