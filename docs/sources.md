# Sources

Generated from `src/sources/registry.ts` by `pnpm sources:docs`. Do not edit by hand.

`pnpm sources:status` shows which of these have exports on this machine and how many records are ingested; `pnpm sources:guide <key>` prints the export playbook for one source.

Status: `implemented` sources import from their export; `needs-external-tool` sources import too, but their input comes from a tool Exomem does not ship (see Requirements); `export-only` sources have no importer yet, so keep the raw export for a future one.

| Key | Source | Status | Ingest | Exports go to | Docs |
| --- | --- | --- | --- | --- | --- |
| `facebook_messenger` | Facebook Messenger | implemented | `pnpm ingest:messenger` | Download every ZIP part unchanged into data/facebook/. Do not unzip them. | [docs/sources/facebook/facebook-messenger.md](../docs/sources/facebook/facebook-messenger.md), [docs/sources/facebook/facebook.md](../docs/sources/facebook/facebook.md) |
| `twitter` | Twitter/X | implemented | `pnpm ingest:twitter` | Download the archive ZIP unchanged into data/twitter/. | [docs/sources/twitter/twitter.md](../docs/sources/twitter/twitter.md), [docs/sources/twitter/export-options.md](../docs/sources/twitter/export-options.md) |
| `roam_research` | Roam Research | implemented | `pnpm ingest:roam` | Put the downloaded ZIP or the extracted .json file into data/roam/. | [docs/sources/roam/roam.md](../docs/sources/roam/roam.md) |
| `obsidian` | Obsidian | implemented | `pnpm ingest:obsidian` | OBSIDIAN_VAULT_PATH in .env (absolute path), otherwise data/obsidian/. Re-running pnpm ingest:obsidian picks up edits incrementally. | [docs/sources/obsidian/obsidian.md](../docs/sources/obsidian/obsidian.md), [docs/obsidian-ingestion.md](../docs/obsidian-ingestion.md) |
| `personal_recordings` | Personal Voice Recordings | needs-external-tool | `pnpm ingest:recordings` | data/recordings/transcripts/<YYYY-MM-DD>/<HH-MM-SS>.transcript.json | [docs/sources/recordings/recordings.md](../docs/sources/recordings/recordings.md) |
| `whatsapp` | WhatsApp | implemented | `pnpm ingest:whatsapp` | Unzip into data/whatsapp/, one folder or .txt file per chat; the chat title comes from the file or folder name. Then run pnpm ingest:whatsapp --primary-user-name="<your name as it appears in the chats>". | [docs/sources/whatsapp/whatsapp.md](../docs/sources/whatsapp/whatsapp.md), [docs/sources/whatsapp/export-options.md](../docs/sources/whatsapp/export-options.md) |
| `telegram` | Telegram | implemented | `pnpm ingest:telegram` | Move the export folder (it contains result.json) into data/telegram/. Then run pnpm ingest:telegram --primary-user-name="<your Telegram name>". | [docs/sources/telegram/telegram.md](../docs/sources/telegram/telegram.md), [docs/sources/telegram/export-options.md](../docs/sources/telegram/export-options.md) |
| `signal` | Signal | export-only | — | Keep the raw export unchanged in data/signal/ so a future ingester can read it. | [docs/sources/signal/export-options.md](../docs/sources/signal/export-options.md) |
| `apple_messages` | Apple Messages | implemented | `pnpm ingest:apple-messages` | Put the copied chat.db into data/apple-messages/. Then run pnpm ingest:apple-messages --primary-user-name="<your name>". People appear by phone number or email address, since chat.db holds no contact names. | [docs/sources/apple-messages/apple-messages.md](../docs/sources/apple-messages/apple-messages.md), [docs/sources/apple-messages/export-options.md](../docs/sources/apple-messages/export-options.md) |
| `discord` | Discord | export-only | — | Keep the raw export unchanged in data/discord/ so a future ingester can read it. | [docs/sources/discord/export-options.md](../docs/sources/discord/export-options.md) |
| `snapchat` | Snapchat | export-only | — | Keep the raw export unchanged in data/snapchat/ so a future ingester can read it. | [docs/sources/snapchat/export-options.md](../docs/sources/snapchat/export-options.md) |
| `apple_notes` | Apple Notes | implemented | `pnpm ingest:apple-notes` | Put the exported folders of .md files into data/apple-notes/export/ (or set APPLE_NOTES_EXPORT_PATH). Then run pnpm ingest:apple-notes. | [docs/sources/apple-notes/apple-notes.md](../docs/sources/apple-notes/apple-notes.md), [docs/sources/apple-notes/export-options.md](../docs/sources/apple-notes/export-options.md) |
| `notion` | Notion | implemented | `pnpm ingest:notion` | Unzip the export into data/notion/export/ (or set NOTION_EXPORT_PATH). Then run pnpm ingest:notion. Pages are read as notes; database CSV files are kept but not read. | [docs/sources/notion/notion.md](../docs/sources/notion/notion.md), [docs/sources/notion/export-options.md](../docs/sources/notion/export-options.md) |
| `evernote` | Evernote | export-only | — | Keep the raw export unchanged in data/evernote/ so a future ingester can read it. | [docs/sources/evernote/export-options.md](../docs/sources/evernote/export-options.md) |
| `location_log` | Location Log (iOS) | export-only | — | Keep the raw export unchanged in data/location/ so a future ingester can read it. | [docs/sources/location/location.md](../docs/sources/location/location.md) |

## Export playbooks

### Facebook Messenger (`facebook_messenger`)

Request a JSON "Download your information" export from Meta Accounts Center.

1. Open https://accountscenter.facebook.com/info_and_permissions/dyi/ (Accounts Center → Your information and permissions → Download your information).
2. Choose "Download or transfer information", pick the Facebook profile, then "All available information" (or at least Messages).
3. Set format to JSON, media quality as you prefer, date range "All time", and create the files.

- Arrival: Meta notifies you by email and in Accounts Center when the export is ready (minutes to a few days); large accounts arrive as several ZIP parts that stay downloadable for a few days.
- Placement: Download every ZIP part unchanged into data/facebook/. Do not unzip them.
- With the user's browser tool (only after they agree): With a browser tool and the user already logged in to Facebook, an agent can open Accounts Center, select the JSON options above and later download the ZIP parts; it must not type the user's password.
- Ingest: `pnpm ingest:messenger` (parameters: target `messenger_ingest` in docs/configuration.md)

### Twitter/X (`twitter`)

Request the official X account archive.

1. On x.com open More → Settings and privacy → Your account → Download an archive of your data.
2. Confirm your identity when X asks and press "Request archive".

- Arrival: X sends an email and an in-app notification when the archive is ready, usually within a day or two; the download link expires after a few days.
- Placement: Download the archive ZIP unchanged into data/twitter/.
- With the user's browser tool (only after they agree): With a browser tool and the user logged in to x.com, an agent can open the archive page and press "Request archive", and later download the ZIP from the same page.
- Ingest: `pnpm ingest:twitter` (parameters: target `twitter_ingest` in docs/configuration.md)

### Roam Research (`roam_research`)

Export the whole Roam graph as JSON.

1. Open the graph in Roam, then ••• (top right) → Export All → format JSON → Export All.

- Arrival: Roam downloads a ZIP containing one JSON file immediately.
- Placement: Put the downloaded ZIP or the extracted .json file into data/roam/.
- With the user's browser tool (only after they agree): With a browser tool on a logged-in Roam tab, an agent can open the export menu and start the JSON export.
- Ingest: `pnpm ingest:roam` (parameters: target `roam_ingest` in docs/configuration.md)

### Obsidian (`obsidian`)

No export needed: Exomem reads the vault folder directly and never modifies it.

1. Find the vault folder: in Obsidian open the vault switcher (Manage vaults) and choose "Reveal in Finder", or use the folder the vault was created in.
2. Set OBSIDIAN_VAULT_PATH in .env to that absolute path, or copy/symlink the vault to data/obsidian/.

- Arrival: Immediate.
- Placement: OBSIDIAN_VAULT_PATH in .env (absolute path), otherwise data/obsidian/. Re-running pnpm ingest:obsidian picks up edits incrementally.
- Ingest: `pnpm ingest:obsidian` (parameters: target `obsidian_ingest` in docs/configuration.md)

### Personal Voice Recordings (`personal_recordings`)

Ingests transcript artifacts produced by a separate transcription pipeline, not raw audio.

1. Run a transcriber that writes `*.transcript.json` artifacts in the format described in docs/sources/recordings/recordings.md.
2. Point it at data/recordings/transcripts/ (or set the handoff directory with --handoff-dir).

- Arrival: As fast as the transcriber processes audio.
- Placement: data/recordings/transcripts/<YYYY-MM-DD>/<HH-MM-SS>.transcript.json
- Ingest: `pnpm ingest:recordings` (parameters: target `recordings_ingest` in docs/configuration.md)
- Requirements: Exomem does not transcribe audio: this needs a transcription pipeline that writes the artifacts described in docs/sources/recordings/recordings.md. Skip this source unless one already runs.

### WhatsApp (`whatsapp`)

Export each chat from the WhatsApp app ("Export chat", without media) and unzip the result.

1. In WhatsApp open a chat → the contact or group name → "Export chat" → "Without media".
2. Save or send the file to this computer; iOS produces a ZIP holding _chat.txt, Android a "WhatsApp Chat with <name>.txt".
3. Repeat for every chat worth keeping. Whole-account history needs a device backup instead (docs/sources/whatsapp/export-options.md).

- Arrival: Immediate, one chat at a time.
- Placement: Unzip into data/whatsapp/, one folder or .txt file per chat; the chat title comes from the file or folder name. Then run pnpm ingest:whatsapp --primary-user-name="<your name as it appears in the chats>".
- Ingest: `pnpm ingest:whatsapp` (parameters: target `messenger_ingest` in docs/configuration.md)

### Telegram (`telegram`)

Telegram Desktop → Settings → Advanced → Export Telegram data, in JSON format.

1. Open Telegram Desktop (not the phone app) → Settings → Advanced → Export Telegram data.
2. Tick the chat types to include, untick media, and choose "Machine-readable JSON".
3. Start the export; Telegram may ask to confirm it from another device first.

- Arrival: Usually minutes; a first export request can be delayed 24 hours for security.
- Placement: Move the export folder (it contains result.json) into data/telegram/. Then run pnpm ingest:telegram --primary-user-name="<your Telegram name>".
- Ingest: `pnpm ingest:telegram` (parameters: target `messenger_ingest` in docs/configuration.md)

### Signal (`signal`)

Signal Desktop → Settings → Chats → Export chat history (JSON, media optional).

1. Follow the recommended path in docs/sources/signal/export-options.md.

- Arrival: See docs/sources/signal/export-options.md.
- Placement: Keep the raw export unchanged in data/signal/ so a future ingester can read it.
- Ingest: not implemented yet; keep the raw export for a future ingester.

### Apple Messages (`apple_messages`)

No Apple export exists; copy ~/Library/Messages/chat.db from a Mac that has synced the full history.

1. On the Mac, enable Messages in iCloud and let it finish syncing so chat.db holds the whole history.
2. Give the terminal Full Disk Access (System Settings → Privacy & Security), then copy ~/Library/Messages/chat.db (with chat.db-wal and chat.db-shm when present) while Messages is closed.

- Arrival: Immediate.
- Placement: Put the copied chat.db into data/apple-messages/. Then run pnpm ingest:apple-messages --primary-user-name="<your name>". People appear by phone number or email address, since chat.db holds no contact names.
- Ingest: `pnpm ingest:apple-messages` (parameters: target `messenger_ingest` in docs/configuration.md)

### Discord (`discord`)

User Settings → Data & Privacy → Request your data; Discord emails a ZIP of JSON within days (up to 30).

1. Follow the recommended path in docs/sources/discord/export-options.md.

- Arrival: See docs/sources/discord/export-options.md.
- Placement: Keep the raw export unchanged in data/discord/ so a future ingester can read it.
- Ingest: not implemented yet; keep the raw export for a future ingester.

### Snapchat (`snapchat`)

accounts.snapchat.com → My Data, all categories and all time; download the ZIP when ready.

1. Follow the recommended path in docs/sources/snapchat/export-options.md.

- Arrival: See docs/sources/snapchat/export-options.md.
- Placement: Keep the raw export unchanged in data/snapchat/ so a future ingester can read it.
- Ingest: not implemented yet; keep the raw export for a future ingester.

### Apple Notes (`apple_notes`)

No official bulk export; a local macOS exporter writes one Markdown file per note.

1. Export the notes to Markdown with a local exporter (see docs/sources/apple-notes/export-options.md), keeping the folder structure.

- Arrival: Immediate.
- Placement: Put the exported folders of .md files into data/apple-notes/export/ (or set APPLE_NOTES_EXPORT_PATH). Then run pnpm ingest:apple-notes.
- Ingest: `pnpm ingest:apple-notes` (parameters: target `obsidian_ingest` in docs/configuration.md)

### Notion (`notion`)

Settings → Workspace → General → Export all workspace content, as Markdown & CSV.

1. In Notion open Settings → Workspace → General → "Export all workspace content".
2. Choose "Markdown & CSV", include subpages, and create folders for subpages.
3. Download the ZIP from the email or the in-app notification.

- Arrival: Minutes for small workspaces; large ones arrive by email link.
- Placement: Unzip the export into data/notion/export/ (or set NOTION_EXPORT_PATH). Then run pnpm ingest:notion. Pages are read as notes; database CSV files are kept but not read.
- Ingest: `pnpm ingest:notion` (parameters: target `obsidian_ingest` in docs/configuration.md)

### Evernote (`evernote`)

The open-source evernote-backup CLI syncs the account and exports one ENEX file per notebook.

1. Follow the recommended path in docs/sources/evernote/export-options.md.

- Arrival: See docs/sources/evernote/export-options.md.
- Placement: Keep the raw export unchanged in data/evernote/ so a future ingester can read it.
- Ingest: not implemented yet; keep the raw export for a future ingester.

### Location Log (iOS) (`location_log`)

Export the GPS history JSON from the Location Log iOS app.

1. Follow the recommended path in docs/sources/location/location.md.

- Arrival: See docs/sources/location/location.md.
- Placement: Keep the raw export unchanged in data/location/ so a future ingester can read it.
- Ingest: not implemented yet; keep the raw export for a future ingester.

