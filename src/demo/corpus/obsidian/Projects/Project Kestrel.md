---
title: Project Kestrel
tags:
  - work
  - project
status: launched
created: 2026-01-19
---

# Project Kestrel

Replace the nightly import behind the operations dashboard with an event queue, so the numbers are minutes old instead of a day old. Working with [[Jonas Berg]].

## Decisions

- 2026-01-19 — Move from the nightly cron import to an event queue. Start with a Postgres-backed queue (pg-boss or similar) so we add no new infrastructure.
- 2026-02-11 — Prototype reaches the dashboard in under 30 seconds. Retries become idempotent through a unique constraint on the event id, not custom dedup code.
- 2026-03-02 — Launch on 2026-04-22. Feature freeze on 2026-04-01, bug fixes only after that.
- 2026-04-20 — Add a dead letter queue alert (page on-call if events sit there for more than ten minutes) and show the age of the newest event on the dashboard.

## Launch

Live on 2026-04-22. Zero failed events the first night; the dashboard showed data about 40 seconds old.

## Retro (2026-04-28)

- Went well: the boring queue choice, the early feature freeze, one owner per alert.
- Could improve: load-test with production volumes earlier; the first replay of a backlog took 25 minutes.
- Action: write a runbook for replaying the dead letter queue.
