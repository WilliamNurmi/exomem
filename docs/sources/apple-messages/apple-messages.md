# Apple Messages

Exomem imports the Messages history available on a synced Mac, including messages with only attachments, tapbacks, replies, edits, and group events.

## Export and import

Give the terminal Full Disk Access if macOS denies access to Messages. Let Messages finish syncing and downloading any media you want to keep, then run:

```sh
pnpm export:apple-messages
pnpm ingest:apple-messages --primary-user-name="Robin Halden"
```

The exporter uses SQLite's online backup API, including committed changes in the write-ahead log. It copies available attachment bytes into checksum-addressed objects and saves a new immutable snapshot under the Apple Messages data directory. The receipt includes unambiguous contact labels matching the library's phone numbers or email addresses. Run both commands again after syncing more history. The importer verifies the receipt, database and selected media checksums.

Use `--source-dir` to select a particular archived snapshot directory, a copied `chat.db`, or a directory containing one copied database. For each manual copy, use a fresh directory and keep its SQLite sidecars and the original relative `Attachments/` tree together. Retain that directory after import. Earlier records link to the files at those paths, so replacing a copy in place breaks their provenance. A standalone database supplies handles for names. The exporter accepts `--library` for an alternative library and `--output` for an alternative snapshot store. Alternative libraries use their own handles without looking up contacts on the host.

## Completed iPhone backups

On the computer holding a completed Finder or Apple Devices backup, run
`pnpm export:iphone apple-messages "/path/to/backup"`. For an encrypted backup enter the
password in the local terminal prompt. Use the printed `--source-dir` path to import that
snapshot. The exporter keeps the original SMS database, its sidecars, available attachment
files and a checksum inventory. The separate `chat.db` contains the committed SQLite view
including the WAL. Keep the snapshot directory in place. Cloud-only attachments and messages
outside the device backup can require a synced Mac library.

## SQLite format

A chat row might have GUID `iMessage;-;maya.lindqvist@example.com`. A message with GUID `10000000-0000-0000-0000-000000000101` joins that chat through `chat_message_join(chat_id, message_id)`. An incoming tapback with `associated_message_type = 2001` and `associated_message_guid = p:0/10000000-0000-0000-0000-000000000101` likes its first part. The actor comes from `handle_id` or the outgoing flag. `message_attachment_join(message_id, attachment_id)` links the message to an attachment with a filename such as `~/Library/Messages/Attachments/aa/bb/map.png`.

## Records

- One `apple_message` per native `message.guid`, including textless rows. The preferred text comes from `message.text` or the string in its archived `attributedBody`. Chats use `chat.guid` and derive membership from the chat/handle join and observed senders. Rows without a chat are retained in an unassigned collection. When Apple links a message to several chats, each chat's transcript includes it and points to the same message record. The record uses the first sorted chat GUID as its primary collection and keeps all linked GUIDs in its version metadata.
- Each participant has a source identity keyed by handle. Outgoing messages belong to the primary user. Contact names label identities without changing their identifiers.
- Direct replies, thread roots and reaction targets become `reply_to`, `thread_root` and `reaction_to` relations when their targets exist. Tapback add/remove events retain the actor, reaction type, emoji when supplied, and original part reference. Unresolved target GUIDs stay in metadata.
- Each available attachment links its original local bytes to the message version. Attachment metadata includes its GUID, filename, display name, MIME type, and declared and observed sizes. MCP returns only the final path component for each name, including when reading historical versions. The original path remains in the local Messages snapshot. Unavailable attachments keep their references. `get` with `include.assets` exposes linked assets and supported image thumbnails under the usual MCP size limits.
- Edits keep their native GUID. Archived snapshots carry decoded revision text when available. The raw database retains native rich content, edit summaries, and unrecognized events. Re-importing corrected or edited content versions the existing record.
- Monthly chat transcripts provide searchable windows with references to individual messages. Previous snapshots, message versions, and previously observed history remain available after a partial export.

The older text importer used Messenger-style identifiers. Existing records from it remain readable as their original record types. Native imports use Apple GUIDs and can overlap those older records. The iPhone workflow above reads the history present in its device backup.

### Tapback history

Import distinct snapshots oldest first. A tapback is a native message with its own GUID. On the target, Exomem groups events by sending handle and message part. A later add replaces the same actor's previous choice on that part. A matching native remove retires the choice and preserves the event history. Custom emoji retain their supplied value. An unidentified event keeps its own slot. An unidentified remove cannot revoke another person's reaction.

A partial snapshot retains previously captured events and pending target GUIDs. A tapback can become queryable on its target when a later snapshot supplies the missing message. A stable message GUID also allows earlier text and author information to survive a retraction or an unreadable body. Read the target with `include.reactions` for the effective choices or follow the individual `reaction_to` edges to examine the original actions.
