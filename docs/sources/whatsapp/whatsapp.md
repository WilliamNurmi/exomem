# WhatsApp

`pnpm ingest:whatsapp` imports the staged iPhone backup when present. It also accepts individual text exports. See [Getting WhatsApp history](export-options.md) for the commands to acquire either format.

## iPhone backup

Each `ZWACHATSESSION` row in `ChatStorage.sqlite` supplies a chat identifier. Each `ZWAMESSAGE` row supplies the message, its native stanza ID, author information and a timestamp in seconds since 2001-01-01 UTC. For example, a group identifier has the form `<group-id>@g.us`. A message from Maya Lindqvist could have stanza ID `10000000000101` and body “Meet at the station.” Chat titles and contact display names can change between backups.

The importer derives these records from the snapshot:

- Individual messages, including messages with only media, deleted-message placeholders, and system events. The original type and source row remain available when the subtype has no text renderer.
- Calls from `CallHistory.sqlite` and status entries from `statusDB/Status.sqlite` when present.
- Chat collections, source identities for senders and contacts, authors, and membership. The native outgoing flag identifies the owner.
- File links for attachments and previews supplied in the backup. References to unavailable files are retained. Replies and native parent associations link records when their targets can be resolved.
- Monthly transcripts per chat. Search windows include surrounding messages and link back to their source versions. Partial backups retain earlier messages and their searchable text.

The importer checks each staged file against its recorded SHA-256 digest and size before reading the snapshot. If a later backup omits an attachment, the importer can reuse an earlier copy whose bytes still match its recorded digest. The raw inventory also retains the selected auxiliary databases, metadata and media files which have no structured record of their own. These files stay in local custody for later importer versions. Text from media itself requires a separate transcription or OCR workflow.

Message identity uses the chat identifier and full stanza ID. A changed message receives a new version. Original database files and their checksums provide provenance. Earlier text imports use title-based identities and coexist as separate collections. A shared title cannot establish a reliable cross-format match.

### Reactions and replies

Stage distinct backups in time order. In `ZWAMESSAGEINFO.ZRECEIPTINFO`, recognized entries in the field-7 reaction list carry an emoji, sometimes an actor JID and sometimes a timestamp. The actor stays unknown when the entry omits the JID. A complete readable list can retire a missing reaction on an intact message when its identifiable actor remains present. Missing or unrecognized receipt data, a missing actor and a stripped target retain earlier evidence. The summary links to the source database row through its message.

A same-chat parent row or unambiguous quoted stanza in media metadata supplies a direct reply. Other native parent associations keep their separate relation type. Exomem remembers unresolved stanza references across imports and links them when the target arrives. An explicit deleted-message placeholder with a stable native ID retains a previously captured body and author.

A completed iPhone backup can report a stale size for a SQLite database. The exporter checks
the physical pages, the SQLite integrity result with available sidecars, and any manifest
digest supplied for the mismatch. An accepted discrepancy keeps the manifest size, observed
size and SHA-256 in the snapshot receipt. A damaged database or mismatched media file stops
publication of that snapshot.

## Individual text exports

- One `.txt` file per chat, found recursively under the export path (default `data/whatsapp/`).
- iOS lines: `[12/04/2026, 14:03:22] Name: text`. Android lines: `12/04/2026, 14:03 - Name: text`. 12-hour clocks with AM/PM are accepted.
- Lines without that prefix continue the previous message.
- The chat title comes from the file name (`WhatsApp Chat with <title>.txt`) or, for iOS's `_chat.txt`, from its folder (`WhatsApp Chat - <title>/`).

### Filtered entries

- WhatsApp's own notices (encryption banner, joins, renames) and omitted-media placeholders.
- Media files. Export "Without media".

### Text format limitations

The plain-text format supplies neither the structured reaction receipt nor native reply identifiers.

- Export times are wall-clock times without a timezone; pass `--chat-local-timezone` (default: this computer's timezone).
- Day/month order is detected per file: a first number above 12 means day-first, a second number above 12 means month-first, otherwise day-first.
- A chat's identity is its title, so renaming an exported folder creates a second thread.

### Import a text directory

```
pnpm ingest:whatsapp --source-dir="/path/to/chat exports" --primary-user-name="<your name as shown in the chats>"
```
