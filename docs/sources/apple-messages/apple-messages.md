# Apple Messages

Importer status: MVP (2026-11-13). Reads a copy of the macOS Messages database `chat.db` (iMessage and SMS) and stores chats through the Messenger chat pipeline under the source `apple_messages`.

## What is read

- `chat.db`, found under the export path (default `data/apple-messages/`). The file is opened read-only.
- Tables `chat`, `chat_message_join`, `message`, `handle`.
- Message text from `message.text`, or from the `attributedBody` typedstream when `text` is empty (the usual case since macOS Ventura).
- `message.date` in seconds or nanoseconds since 2001-01-01.

## Assumptions and limits

- People appear as their handles (phone number or email address); `chat.db` holds no contact names. Your own messages are attributed to `--primary-user-name` (default "Me").
- A chat's title is its display name, otherwise the other participants' handles.
- Attachments, reactions and edits are not read.
- Copy `chat.db-wal` and `chat.db-shm` along with `chat.db` when they exist, or quit Messages first, so recent messages are included.

## Run

```
pnpm ingest:apple-messages --primary-user-name="<your name>"
```
