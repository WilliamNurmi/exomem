# WhatsApp

Importer status: MVP (2026-11-13). Reads the text files written by WhatsApp's in-app **Export chat** and stores them through the Messenger chat pipeline under the source `whatsapp`.

## What is read

- One `.txt` file per chat, found recursively under the export path (default `data/whatsapp/`).
- iOS lines: `[12/04/2026, 14:03:22] Name: text`. Android lines: `12/04/2026, 14:03 - Name: text`. 12-hour clocks with AM/PM are accepted.
- Lines without that prefix continue the previous message.
- The chat title comes from the file name (`WhatsApp Chat with <title>.txt`) or, for iOS's `_chat.txt`, from its folder (`WhatsApp Chat - <title>/`).

## What is skipped

- WhatsApp's own notices (encryption banner, joins, renames) and omitted-media placeholders.
- Media files. Export "Without media".

## Assumptions and limits

- Export times are wall-clock times without a timezone; pass `--chat-local-timezone` (default: this computer's timezone).
- Day/month order is detected per file: a first number above 12 means day-first, a second number above 12 means month-first, otherwise day-first.
- A chat's identity is its title, so renaming an exported folder creates a second thread.
- Whole-account history from device backups (see `export-options.md`) is not read yet.

## Run

```
pnpm ingest:whatsapp --primary-user-name="<your name as shown in the chats>"
```
