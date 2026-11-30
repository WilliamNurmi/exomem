# Telegram

Use `pnpm ingest:telegram` to import a Telegram Desktop JSON export. The default input is the configured Telegram data folder. For a particular export, run

```sh
pnpm ingest:telegram --source-dir="/path/to/Telegram export" --dry-run
pnpm ingest:telegram --source-dir="/path/to/Telegram export"
```

A single-chat export has a chat object at the root. Whole-account exports use `chats.list` and optionally `left_chats.list`. Keep the original directory intact and import distinct exports oldest first. Select a single export with `--source-dir` when several are present. [Getting the export](export-options.md)

## Messages and people

Each native chat becomes a collection. User, group and channel identifiers have distinct namespaces. Each `telegram_message` uses the chat and message IDs. Edits create versions, and a shorter later export retains previously seen messages in the monthly searchable transcript. A message version links to the original exported object and the enclosing JSON file. Identical repeated objects yield a single record with every JSON location in its provenance. Conflicting objects with the same native ID stop the import. Each export records its own JSON locations, including when the same object moves or repeats. Replaying an older export can rebuild search embeddings and recover matching missing media. Later observations of the same message supply its current text, attachments and replies. Other selected account data remains in the original export.

For example, the following invented reply belongs to the chat in which it was exported.

```json
{"id": 12, "type": "message", "date_unixtime": "1700000000", "from": "Maya Lindqvist", "from_id": "user10000000000101", "reply_to_message_id": 11, "text": ["Meet at the ", {"type": "bold", "text": "station"}, "."]}
```

Telegram sender IDs identify people. Display names label those IDs. Account information or a Saved Messages dialog identifies the owner. Chat-only exports can use a previously identified owner. A missing sender stays unidentified on first import. A forwarded-from label is separate from authorship. UTC epoch seconds take precedence over the export's local rendering. For dates that only have a wall-clock value, supply the export's IANA timezone with `--chat-local-timezone`.

A native reply yields a `reply_to` edge, including cross-chat targets identified by `reply_to_peer_id`. Pin events use a separate `pins` edge. Unresolved references survive until a later import supplies their targets. Rich-message covers, related articles and formatted poll questions and answers contribute searchable text. Media-only events, polls, service actions and messages without text retain individual records. Desktop can emit an unsupported message with only an ID. Its timestamp remains unknown.

## Reactions and files

A reaction group supplies its type and count and may include a list of recent actors. `get` with `include.reactions` shows observed entries and earlier actor evidence that a partial list could still cover. An anonymous entry with `unattributedCount` represents the remainder of the observed total. Only observed entries contribute to the snapshot total. Custom emoji use their numeric document ID when present. Desktop also uses the same field for a relative sticker path. In that case the checksum identifies matching files across exports. An unavailable sticker keeps its reported count and a snapshot-specific identifier. An unidentified custom emoji leaves only earlier custom choices uncertain. A missing reaction field supplies no evidence of removal. Query a prior snapshot to inspect its evidence. [Telegram Desktop JSON writer](https://github.com/telegramdesktop/tdesktop/blob/dev/Telegram/SourceFiles/export/output/export_output_json.cpp)

Original files, photos and supplied thumbnails, including media nested in rich messages, link to message versions and can be read through the existing MCP asset interface. Missing files and Telegram's omission markers retain attachment metadata. A later partial export may reuse verified earlier bytes with a matching media description. Keep imported directories in their permanent locations.

The older text adapter used Messenger record types and content-based IDs. A unique match in the original export preserves the message record ID and reconciles its author. Unambiguous legacy chats keep their collection ID. Local-only restrictions also cover native chats that shared a legacy ID. Earlier transcripts and unmatched legacy messages remain readable. The import metrics report legacy matches.
