# Facebook Messenger export

This is a subsidiary specification to `docs/sources/facebook/facebook.md`, covering only Messenger-specific export structure.

This document captures the raw schema and structural quirks of the Messenger export found in `data/facebook/*.zip`.

## Archive-level observations

- A large account arrives as many ZIP parts.
- The same archive path can appear in several parts; media files in particular are
  duplicated across many of them.
- A placeholder file `facebook_<numeric_id>.zip` exists in every zip (size `0` bytes).

### Important split behavior

In a split export, the Messenger JSON metadata is expected in exactly one archive:

- thread files `message_*.json`
- root Messenger settings JSON files

The other archives carry media (photos/gifs/videos/audio/files) with no `message_*.json`.

## Path schema

All Messenger data is under:

`your_facebook_activity/messages/`

### Conversation categories

- `inbox/<thread_slug>/message_*.json`
- `archived_threads/<thread_slug>/message_*.json`
- `e2ee_cutover/<thread_slug>/message_*.json`
- `filtered_threads/<thread_slug>/message_*.json`
- `message_requests/<thread_slug>/message_*.json`
- `legacy_threads/<thread_slug>/message_*.json`

### Reviewing and selecting conversations

The default import covers `inbox` and `e2ee_cutover`. Run
`pnpm --silent ingest:messenger --list-threads --metadata-archive-path=<zip>`
to review all six folders before choosing individual threads. The JSON preview
reports counts per conversation across its pages. Known participant matches
use the names of people who exchanged text with the export owner in a direct
conversation in the default folders. The matcher excludes placeholder names. If the owner cannot be
identified from the direct chats, supply `--primary-user-name=<name>`.

To import a reviewed selection, pass `--thread-ids-file=<file>` with a JSON
array of numeric IDs written as strings, for example `["10000000000101"]`.
This selects matching conversations across all six folders. Apply the selection
to each overlapping export oldest first. A partial newer export retains earlier
message text in the searchable transcript.

Automatic archive discovery considers ZIPs that contain pages in the requested
folders or with the selected thread IDs. If several ZIPs match, use
`--metadata-archive-path=<zip>` to choose one.

### Shared assets

- `stickers_used/*.png`
- `photos/*` (root-level message photos bucket; not referenced by thread JSON `uri` in this dump)

### Root Messenger settings files

- `your_chat_settings_on_web.json`
- `messaging_settings.json`
- `information_about_your_devices.json`
- `messenger_active_status_settings.json`
- `messenger_active_status_platform_settings.json`
- `your_messenger_app_install_information.json`
- `autofill_information.json`
- `messenger_contacts_you've_blocked.json`
- `secret_conversations.json`
- `support_messages.json`
- `ai_conversations.json`
- `messenger_ui_settings.json`
- `your_end-to-end_encryption_enabled_messenger_device.json`

## Conversation JSON schema (`message_*.json`)

### Top-level keys

Observed keys across the conversation files:

- always present:
  - `title`
  - `thread_path`
  - `participants`
  - `messages`
  - `magic_words`
  - `is_still_participant`
- optional:
  - `joinable_mode`
  - `image`
  - `is_pending` (typically message requests)

### Top-level object examples

```json
{
  "title": "Thread Title",
  "is_still_participant": true,
  "is_pending": null,
  "thread_path": "inbox/thread_slug_or_id",
  "participants": [{ "name": "..." }],
  "joinable_mode": { "mode": "...", "link": "..." },
  "image": { "uri": "...", "creation_timestamp": 1234567890 },
  "magic_words": [],
  "messages": [ ... ]
}
```

### Message ordering and chunking

- `message_1.json` is newest chunk.
- Messages in each file are sorted descending by `timestamp_ms` (newest first).
- Large threads are paginated at `10,000` messages per file.

## Message object schema

### Common keys

- `sender_name` (string)
- `timestamp_ms` (epoch milliseconds)
- `is_geoblocked_for_viewer` (boolean)
- `is_unsent_image_by_messenger_kid_parent` (boolean)
- `content` (optional string)

### Optional keys and semantics

- `reactions`: list of `{ reaction, actor, timestamp? }`
- `photos`: list of `{ uri, creation_timestamp }`
- `videos`: list of `{ uri, creation_timestamp }`
- `gifs`: list of `{ uri }`
- `audio_files`: list of `{ uri, creation_timestamp }`
- `files`: list of `{ uri, creation_timestamp }`
- `sticker`: `{ uri, ai_stickers }` (`ai_stickers` always empty in this dump)
- `share`: object with keys:
  - `link`
  - `share_text` (optional)
  - `original_content_owner` (rare)
  - `media` (rare)
- `call_duration` (number)
- `missed` (boolean)
- `is_unsent` (boolean)
- `ip` (string; present in older messages)

### Variant notes

- Some messages have no `content` (media-only, call, or system-like events).
- `photos[].uri` can be empty string for a small subset of older messages.
- A few `uri` values point to external `https://interncache-...` URLs, not local files.

### Reply metadata availability

In the export format:

- No explicit reply-linkage fields are present in message objects (for example no `reply_to`, `in_reply_to`, `quoted_message`, or parent message id fields).
- No sidecar Messenger JSON file under `your_facebook_activity/messages/**` provides a reply mapping table.

Implication:

- UI-level "replied to" relations cannot be reconstructed deterministically from the export alone.
- Only heuristic inference is possible (for example by local context, mentions, and timing).

## Conversation categories (from JSON-bearing archive)

Thread folders: `archived_threads`, `e2ee_cutover`, `filtered_threads`, `inbox`,
`legacy_threads`, `message_requests`. A thread fits in one `message_*.json` file unless
it is large; large threads are paginated.

## URI and media consistency

- Media/sticker URIs referenced by thread JSON are almost all local export paths.
  - a few are external URLs
  - a few are empty URI values (all from `photos`)
- Every local URI referenced in thread JSON exists in at least one archive path.

## Format drift checks for new exports

When validating a newly downloaded Messenger export, flag and review changes if any of the following occur:

- conversation files are not named `message_N.json` or paging order/size semantics change
- top-level conversation keys diverge from the documented required+optional key sets
- `messages` stop using `timestamp_ms` epoch milliseconds
- category folders under `your_facebook_activity/messages/` are renamed or new categories appear
- attachment object shapes (`photos`, `videos`, `audio_files`, `files`, `sticker`, `share`) change materially
- URI resolution behavior changes (for example many new unresolved URI forms or local URI miss rates increase)

## Encoding and text quality

Many names/messages are mojibake-encoded in raw JSON (example pattern `\u00c3\u00b6`).

Implication:

- store raw payload as-is
- add normalization in ingestion (decode/repair step) for searchable/display text
- keep original text in metadata for traceability

## Phase 1 decisions (implemented in ingestion design)

### Separate source keys

Use separate source keys even if files stay in one folder:

- `facebook_messenger` for `your_facebook_activity/messages/**`
- `facebook_account` for all non-Messenger Facebook export paths

### Stable thread identifiers (important for re-exports)

Thread folder names (`your_facebook_activity/messages/**/<thread_slug>/`) are typically either:

- `<slug>_<thread_numeric_id>` (most common)
- `<thread_numeric_id>` (numeric-only slug)

The human-readable `<slug>` portion can change across exports (for example contact renames or participant-count changes), while the numeric id stays stable.

Ingestion implication:

- Use `thread_numeric_id` (numeric suffix / numeric-only slug) as the canonical thread identifier (`Collection.externalId`).
- Store `thread_path` and the readable thread title separately (`Collection.externalPath`, `Collection.title`, and metadata), and treat them as mutable display fields.

### Deterministic per-thread order metadata (Suggestion 3)

Capture ordering metadata on each ingested message and store in `Record.metadata`:

- `message_file_index` (from `message_N.json`)
- `message_index_in_file` (array index in that JSON file)
- `source_order_key` (derived stable tuple/string from the two fields above)

For message identity, use a timestamp-centered key with content hash:

- `source_message_key = <thread_external_id>:<timestamp_ms>:<message_content_hash>`

This handles known timestamp collisions while keeping deterministic replay order.

### Text normalization traceability (Suggestion 4)

Keep both raw and normalized text with explicit provenance:

- raw message payload in `RawItem.payloadJson`
- normalized text in `RecordVersion.bodyText`
- normalization trace fields in `RecordVersion.metadata`, e.g.:
  - `normalization_version`
  - `normalization_steps`
  - `raw_text_sha256`
  - `normalized_text_sha256`

No schema migration is required for Phase 1, because metadata fields can hold this.

### Reactions across exports

Import distinct archives oldest first. Exomem identifies each archive by checksum and keeps the original JSON page linked to the message version. A reaction observation records the emoji, source actor label and optional timestamp. Generic account labels leave the actor unknown. Reactions remain queryable on media-only messages. The record flag `has_reactions` reflects the effective collection of reactions.

If you later add a thread from an older ZIP with `--thread-ids-file`, reimport each newer ZIP that covered that thread, oldest to newest. Use the same thread selections as the original imports. Backfilling writes the older observation, while the current reaction list still reflects the evidence available when the newer ZIP was last processed.

When a later comparable list omits a reaction, Exomem retires it from the current result if the actor is identifiable and present and the target still has its contents. A missing list can also supply that evidence when the complete selection reports reaction lists elsewhere. An export that supplies no lists, a missing conversation or message, stripped content, and a missing actor preserve earlier evidence. Repeated loss of an author's message contents in a conversation also protects that author's reactions in that conversation. A blank replacement with a content-derived ID can refer back to a rich target when its thread, unique message time and available author agree. Ambiguous matches remain separate.

Read the target with `get` and `include.reactions` to distinguish `observed` entries from `retained` entries. An earlier snapshot can still show a reaction that has since been retired. Message text and reply edges are independent of reactions. The documented Messenger JSON format supplies no native reply target.

## Deferred notes for later phases

### Deferred 1: multi-file import input tracking

Keep as a future schema update.

Trigger:

- when ingestion consumes more than one archive per logical import batch (especially media phase).

Future direction:

- add a dedicated `import_batch_inputs` table for per-archive provenance.

### Deferred 2: raw item uniqueness scope by container/archive

Keep as a future schema update.

Trigger:

- when raw records from multiple archives are written into one `ImportBatch` and duplicate `source_path` values are expected.

Future direction:

- include `container_path` (or equivalent archive identity) in raw-item uniqueness scope.
