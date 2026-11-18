# Telegram

Importer status: MVP (2026-11-13). Reads `result.json` from Telegram Desktop's **Export Telegram data** (machine-readable JSON) and stores chats through the Messenger chat pipeline under the source `telegram`.

## What is read

- `result.json`, found recursively under the export path (default `data/telegram/`). Both the whole-account shape (`chats.list[]`) and a single exported chat are accepted.
- Messages of type `message` with text. Formatted text (arrays of text entities) is flattened to plain text.
- Thread identity is Telegram's chat `id`, so re-exports update the same thread.

## What is skipped

- Service messages (joins, pins, calls), messages without text, media files.
- Senders without a name appear as "Deleted Account".

## Run

```
pnpm ingest:telegram --primary-user-name="<your Telegram name>"
```
