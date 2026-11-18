# Demo workspace

The demo workspace is a second Exomem instance filled with synthetic memories. exomem.io routes anonymous calls, accounts without a paired device and directory reviewers to it, and every tool result starts with a demo notice.

## Corpus

`src/demo/corpus/` holds the memories of one invented person, Robin Halden, and three invented friends. Nothing in it describes a real person, and it carries no health context.

| Source | Files | Topics |
| --- | --- | --- |
| Messenger | `facebook/your_facebook_activity/messages/inbox/*/message_1.json` (Facebook export layout) | Lisbon trip planning, Project Kestrel decisions, book club, sourdough starter swap |
| Obsidian | `obsidian/` vault with people, project, trip, reading, kitchen, garden and talk notes plus two daily notes, and one synthetic image attachment (`Attachments/sourdough-crumb.png`, embedded in the sourdough log) | Same topics from the note-taking side; the attachment exercises `get` with `include.assets` and the `exomem://asset` resource |
| Voice memos | `recordings/<date>/<time>.transcript.json` (transcriber artifact v2) | Talk preparation, the sourdough hydration change, a Kestrel launch idea |
| WhatsApp | `whatsapp/` with one iOS-style export (`WhatsApp Chat - Porto planning/_chat.txt`) and one Android-style file | Porto trip in September 2026 (dates, neighbourhood, flat, day trips), borrowing a cargo bike |
| Telegram | `telegram/result.json` (Telegram Desktop JSON export, account shape) | Book club: the next pick and the August meeting |
| Apple Messages | `apple-messages/messages.json`, written into a `chat.db` by the seed step | Book recommendations, a balcony watering rota. People appear as `@example.com` handles, as in a real `chat.db` |
| Notion | `notion/export/` in Notion's Markdown export layout (ids in file names, linked pages) | Reading list, gift ideas, flat maintenance log |
| Apple Notes | `apple-notes/export/` Markdown, one file per note | Packing list, talk ideas, recommendations, a recipe |

The newer sources are dated June to September 2026, after the spring topics, so the
review cases about Lisbon, sourdough, Kestrel and Priya keep their answers.

The topics overlap on purpose, so cross-source questions work: "What hydration do I use for sourdough now and why?" finds the voice memo, the bake log and the chat with Priya.

Edit the files directly. `src/tests/demo-corpus.test.ts` checks that only the synthetic cast appears and that the Messenger threads stay newest-first. `src/tests/demo-corpus.integration.test.ts` ingests the corpus through the real ingesters into a scratch database.

## Run it

```bash
pnpm demo:init                                   # once: writes .env.demo from .env
EXOMEM_ENV_FILE=.env.demo pnpm demo:seed         # creates, migrates and fills the demo database
EXOMEM_ENV_FILE=.env.demo pnpm mcp:http          # serves it in demo mode
```

`pnpm demo:init` copies only the plain settings from `.env`, such as the embedding endpoint. It drops comments and every `OBSIDIAN_*`, `RECORDINGS_*` and primary-user key. It then sets the following.

| Key | Demo value |
| --- | --- |
| `DATABASE_URL`, `SHADOW_DATABASE_URL` | Same server, database name with a `_demo` suffix |
| `EXOMEM_MCP_HTTP_PORT` | `7412`, so the demo and the owner's server can run side by side |
| `EXOMEM_MCP_DEMO_MODE` | `true` |
| `EXOMEM_MCP_TOKEN` | A fresh random token |
| `EXOMEM_FEEDBACK_LOG_PATH` | `docs/dogfooding-log.demo.md`, so direct-connection `log_feedback` entries stay apart from the owner's log (relayed feedback is kept by exomem.io, not the demo) |
| `EXOMEM_REMOTE_EXPOSURE_PATH` | `config/remote-exposure.demo.json`, so the owner's local-only flags do not hide demo sources |
| `EXOMEM_LINK_STATE_PATH`, `EXOMEM_LINK_DEVICE_NAME` | `local/link.demo.json` and `exomem-demo`, so the demo's link daemon pairs separately from the owner's |

`EXOMEM_ENV_FILE` works for every `pnpm` script that runs through `dx`. A configured file that does not exist is an error, so a typo never falls back to the owner's `.env`.

`pnpm demo:seed` refuses any database whose name lacks `demo`. It stages the Messenger folder as a zip, then runs `pnpm ingest:messenger`, `pnpm ingest:obsidian` and `pnpm ingest:recordings` with path overrides. The demo therefore goes through the same commands a new user runs. Re-running converges on the same records. `--deterministic-embeddings` skips the embedding service for offline smoke runs, but search quality is then meaningless.

## In production

On the exomem.io host the demo instance runs next to the relay with its own link daemon registered to the reserved `demo` account. The relay sends device-less and anonymous calls there. The embedding model must match the one the corpus was seeded with; re-run `demo:seed` after changing models.
