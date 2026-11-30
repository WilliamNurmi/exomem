# Sources

Generated from `src/sources/registry.ts` by `pnpm sources:docs`. Do not edit by hand.

`pnpm sources:status` shows which of these have exports on this machine and how many records are ingested; `pnpm sources:guide <key>` prints the export playbook for one source.

Status: `implemented` sources import from their export; `needs-external-tool` sources import too, but their input comes from a tool Exomem does not ship (see Requirements); `export-only` sources have no importer yet, so keep the raw export for a future one.

| Key | Source | Status | Ingest | Exports go to | Docs |
| --- | --- | --- | --- | --- | --- |
| `facebook_messenger` | Facebook Messenger | implemented | `pnpm ingest:messenger` | Download every ZIP part unchanged into data/facebook/. Do not unzip them. | [docs/sources/facebook/facebook-messenger.md](../docs/sources/facebook/facebook-messenger.md), [docs/sources/facebook/facebook.md](../docs/sources/facebook/facebook.md) |
| `instagram` | Instagram Direct Messages | implemented | `pnpm ingest:instagram` | Place all unchanged ZIP parts of one export together in data/instagram/. | [docs/sources/instagram/instagram.md](../docs/sources/instagram/instagram.md) |
| `apple_music` | Apple Music | implemented | `pnpm ingest:apple-music` | Keep the account ZIPs, extracted music history files or local snapshots under data/apple-music/. | [docs/sources/apple-music/apple-music.md](../docs/sources/apple-music/apple-music.md) |
| `lastfm` | Last.fm | implemented | `pnpm ingest:lastfm` | Place the downloaded Last.fm Stats JSON or CSV in data/lastfm/. | [docs/sources/lastfm/lastfm.md](../docs/sources/lastfm/lastfm.md) |
| `spotify` | Spotify | implemented | `pnpm ingest:spotify` | Place the ZIP or extracted history files in data/spotify/. For multiple accounts, use a stable subdirectory for each account. | [docs/sources/spotify/spotify.md](../docs/sources/spotify/spotify.md) |
| `twitter` | Twitter/X | implemented | `pnpm ingest:twitter` | Download the archive ZIP unchanged into data/twitter/. | [docs/sources/twitter/twitter.md](../docs/sources/twitter/twitter.md), [docs/sources/twitter/export-options.md](../docs/sources/twitter/export-options.md) |
| `roam_research` | Roam Research | implemented | `pnpm ingest:roam` | Put the downloaded ZIP or the extracted .json file into data/roam/. | [docs/sources/roam/roam.md](../docs/sources/roam/roam.md) |
| `obsidian` | Obsidian | implemented | `pnpm ingest:obsidian` | OBSIDIAN_VAULT_PATH in .env (absolute path), otherwise data/obsidian/. Re-running pnpm ingest:obsidian picks up edits incrementally. | [docs/sources/obsidian/obsidian.md](../docs/sources/obsidian/obsidian.md), [docs/obsidian-ingestion.md](../docs/obsidian-ingestion.md) |
| `apple_voice_memos` | Apple Voice Memos | implemented | `pnpm ingest:apple-voice-memos` | data/apple-voice-memos/CloudRecordings.db with the original audio alongside it | [docs/sources/apple-voice-memos/apple-voice-memos.md](../docs/sources/apple-voice-memos/apple-voice-memos.md) |
| `personal_recordings` | Personal Voice Recordings | needs-external-tool | `pnpm ingest:recordings` | data/recordings/transcripts/<recording key>.transcript.json | [docs/sources/recordings/recordings.md](../docs/sources/recordings/recordings.md) |
| `whatsapp` | WhatsApp | implemented | `pnpm ingest:whatsapp` | The exporter writes under $DATA_DIR/whatsapp/ios. Run pnpm ingest:whatsapp. To select a separate text export, pass --source-dir=<transcript folder>. | [docs/sources/whatsapp/whatsapp.md](../docs/sources/whatsapp/whatsapp.md), [docs/sources/whatsapp/export-options.md](../docs/sources/whatsapp/export-options.md) |
| `telegram` | Telegram | implemented | `pnpm ingest:telegram` | Keep the complete export folder under data/telegram/ and run pnpm ingest:telegram. For multiple exports, select one per run with --source-dir. | [docs/sources/telegram/telegram.md](../docs/sources/telegram/telegram.md), [docs/sources/telegram/export-options.md](../docs/sources/telegram/export-options.md) |
| `signal` | Signal | export-only | — | Keep the raw export unchanged in data/signal/ so a future ingester can read it. | [docs/sources/signal/export-options.md](../docs/sources/signal/export-options.md) |
| `apple_messages` | Apple Messages | implemented | `pnpm ingest:apple-messages` | Run pnpm ingest:apple-messages. The exporter writes under $DATA_DIR/apple-messages/. Select a particular snapshot or copied chat.db with --source-dir. | [docs/sources/apple-messages/apple-messages.md](../docs/sources/apple-messages/apple-messages.md), [docs/sources/apple-messages/export-options.md](../docs/sources/apple-messages/export-options.md) |
| `discord` | Discord | export-only | — | Keep the raw export unchanged in data/discord/ so a future ingester can read it. | [docs/sources/discord/export-options.md](../docs/sources/discord/export-options.md) |
| `snapchat` | Snapchat | export-only | — | Keep the raw export unchanged in data/snapchat/ so a future ingester can read it. | [docs/sources/snapchat/export-options.md](../docs/sources/snapchat/export-options.md) |
| `apple_notes` | Apple Notes | implemented | `pnpm ingest:apple-notes` | Put the exported folders of .md files into data/apple-notes/export/ (or set APPLE_NOTES_EXPORT_PATH). Then run pnpm ingest:apple-notes. | [docs/sources/apple-notes/apple-notes.md](../docs/sources/apple-notes/apple-notes.md), [docs/sources/apple-notes/export-options.md](../docs/sources/apple-notes/export-options.md) |
| `notion` | Notion | implemented | `pnpm ingest:notion` | Unzip the export into data/notion/export/ (or set NOTION_EXPORT_PATH). Then run pnpm ingest:notion. Pages are read as notes; database CSV files are kept but not read. | [docs/sources/notion/notion.md](../docs/sources/notion/notion.md), [docs/sources/notion/export-options.md](../docs/sources/notion/export-options.md) |
| `evernote` | Evernote | export-only | — | Keep the raw export unchanged in data/evernote/ so a future ingester can read it. | [docs/sources/evernote/export-options.md](../docs/sources/evernote/export-options.md) |
| `location_log` | Location Log (iOS) | implemented | `pnpm ingest:location` | Copy the files into data/location/ and run pnpm ingest:location. | [docs/sources/location/location.md](../docs/sources/location/location.md) |
| `google_maps` | Google Maps Timeline | implemented | `pnpm ingest:google-maps` | Copy the Timeline JSON or extracted Location History folder into data/google-maps/ and run pnpm ingest:google-maps. | [docs/sources/google-maps/google-maps.md](../docs/sources/google-maps/google-maps.md) |

## Export playbooks

### Facebook Messenger (`facebook_messenger`)

Request a JSON "Download your information" export from Meta Accounts Center.

1. Open https://accountscenter.facebook.com/info_and_permissions/dyi/ (Accounts Center → Your information and permissions → Download your information).
2. Choose Create export, the Facebook profile and Export to device. For a messages-only request, clear preselected categories and select Messages.
3. Verify JSON, the requested date range (All time for full history) and media quality before submitting. Confirm the provider shows the request as pending.

- Arrival: Meta notifies you by email and in Accounts Center when the export is ready (minutes to a few days); large accounts arrive as several ZIP parts that stay downloadable for a few days.
- Placement: Download every ZIP part unchanged into data/facebook/. Do not unzip them.
- With the user's browser tool (only after they agree): With a browser tool and the user already logged in to Facebook, an agent can open Accounts Center, select the JSON options above and later download the ZIP parts; it must not type the user's password.
- Ingest: `pnpm ingest:messenger` (parameters: target `messenger_ingest` in docs/configuration.md)

### Instagram Direct Messages (`instagram`)

Request a JSON export of the Instagram profile in Meta Accounts Center.

1. Choose Create export, select the Instagram profile and choose Export to device.
2. Include Messages or all available information, select All time and JSON, then start the export.

- Arrival: Meta sends a notification when the download is ready.
- Placement: Place all unchanged ZIP parts of one export together in data/instagram/.
- Ingest: `pnpm ingest:instagram` (parameters: target `instagram_ingest` in docs/configuration.md)

### Apple Music (`apple_music`)

Request Apple Media Services information for account listening history or export local play counters from Music on a Mac.

1. For account history, sign in at https://privacy.apple.com, request a copy of your data, and select Apple Media Services information.
2. Download all parts of the account package. Keep the ZIPs intact or extract the Apple Music history and library files together.
3. For this Mac’s Music library, run pnpm export:apple-music. Allow the terminal to control Music if prompted.

- Arrival: Local snapshots are available immediately. Apple emails when the requested download is ready.
- Placement: Keep the account ZIPs, extracted music history files or local snapshots under data/apple-music/.
- Ingest: `pnpm ingest:apple-music` (parameters: target `apple_music_ingest` in docs/configuration.md)

### Last.fm (`lastfm`)

Download a Last.fm Stats dataset for your Last.fm account.

1. Open https://lastfmstats.com, enter your Last.fm username and wait for all pages of scrobbles to load.
2. Use the dataset export to save the JSON or CSV file. Keep its lastfmstats- filename prefix.

- Arrival: The browser downloads the dataset when you export it.
- Placement: Place the downloaded Last.fm Stats JSON or CSV in data/lastfm/.
- Ingest: `pnpm ingest:lastfm` (parameters: target `lastfm_ingest` in docs/configuration.md)

### Spotify (`spotify`)

Request Extended streaming history from Spotify Account Privacy.

1. Open https://www.spotify.com/account/privacy/ and request Extended streaming history. Account data also contains recent plays.
2. Follow the matching request confirmation email and verify the account page shows preparation. The later delivery email links to the download.

- Arrival: Spotify sends a download link by email.
- Placement: Place the ZIP or extracted history files in data/spotify/. For multiple accounts, use a stable subdirectory for each account.
- Ingest: `pnpm ingest:spotify` (parameters: target `spotify_ingest` in docs/configuration.md)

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

### Apple Voice Memos (`apple_voice_memos`)

Copy the synced Voice Memos Recordings folder from the Mac.

1. Open Voice Memos and wait for the recordings to download. Open the transcript for recordings that need one.
2. Quit Voice Memos and copy the contents of its Recordings folder into an empty snapshot directory. Keep CloudRecordings.db, any SQLite sidecars, and the original audio together.
3. For audio that needs a fresh transcript, run the on-device Apple Dictation helper described in the source notes.

- Arrival: Once iCloud has downloaded the recordings to the Mac.
- Placement: data/apple-voice-memos/CloudRecordings.db with the original audio alongside it
- Ingest: `pnpm ingest:apple-voice-memos` (parameters: target `apple_voice_memos_ingest` in docs/configuration.md)

### Personal Voice Recordings (`personal_recordings`)

Import existing transcripts or prepare loose recordings with a local recognizer.

1. Run a transcriber that writes `*.transcript.json` artifacts in the format described in docs/sources/recordings/recordings.md.
2. For loose audio and a local recognizer’s timed JSON, use pnpm prepare:recording <audio> <json> <engine> <model>.
3. Use data/recordings/transcripts/ for handoff files or select their directory with --handoff-dir.

- Arrival: As fast as the transcriber processes audio.
- Placement: data/recordings/transcripts/<recording key>.transcript.json
- Ingest: `pnpm ingest:recordings` (parameters: target `recordings_ingest` in docs/configuration.md)
- Requirements: Reuse compatible v2 artifacts or prepare selected audio with a local transcriber using the recording guide. Verify one searchable clip before processing the remainder.

### WhatsApp (`whatsapp`)

Create a local iPhone backup with Apple Devices on Windows or Finder on Mac, or export individual chats from the phone.

1. Connect and unlock the iPhone, approve Trust on the phone, then select it in Apple Devices or Finder. Under General, use Back Up Now to create the local backup and preserve the owner’s recurring backup preference.
2. Wait for completion. Under Manage Backups, right-click the backup and choose Show in Explorer or Show in Finder. Run pnpm export:whatsapp "/path/to/backup" on that computer (inside WSL on Windows). Enter any backup password privately in the terminal.
3. For individual chats on iOS or Android, choose Export chat without media and unzip the transcript.

- Arrival: Available once the local iPhone backup or individual chat export finishes.
- Placement: The exporter writes under $DATA_DIR/whatsapp/ios. Run pnpm ingest:whatsapp. To select a separate text export, pass --source-dir=<transcript folder>.
- Ingest: `pnpm ingest:whatsapp` (parameters: target `messenger_ingest` in docs/configuration.md)

### Telegram (`telegram`)

Telegram Desktop → Settings → Advanced → Export Telegram data, in JSON format.

1. Open Telegram Desktop (Telegram Lite in the Mac App Store) → Settings → Advanced → Export Telegram data.
2. Select the chat and media types, size limit and "Machine-readable JSON". Include account information to identify your outgoing messages.
3. Start the export. If Telegram applies a 24-hour delay, return to the same app and confirm the export when it is ready.

- Arrival: Usually minutes; a first export request can be delayed 24 hours for security.
- Placement: Keep the complete export folder under data/telegram/ and run pnpm ingest:telegram. For multiple exports, select one per run with --source-dir.
- Ingest: `pnpm ingest:telegram` (parameters: target `messenger_ingest` in docs/configuration.md)

### Signal (`signal`)

Signal Desktop → Settings → Chats → Export chat history (JSON, media optional).

1. Follow the recommended path in docs/sources/signal/export-options.md.

- Arrival: See docs/sources/signal/export-options.md.
- Placement: Keep the raw export unchanged in data/signal/ so a future ingester can read it.
- Ingest: not implemented yet; keep the raw export for a future ingester.

### Apple Messages (`apple_messages`)

Snapshot a synced Mac Messages library or extract Messages from a completed local iPhone backup.

1. On the Mac, enable Messages in iCloud and let it finish syncing so chat.db holds the whole history.
2. Give the terminal Full Disk Access if needed, then run pnpm export:apple-messages.
3. For an existing iPhone backup, run pnpm export:iphone apple-messages <backup> and use the printed import path.

- Arrival: Immediate.
- Placement: Run pnpm ingest:apple-messages. The exporter writes under $DATA_DIR/apple-messages/. Select a particular snapshot or copied chat.db with --source-dir.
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

Export GPS history from Location Log as JSON or GPX.

1. Choose the desired time range in Location Log and save the JSON or GPX export, or run pnpm export:iphone location <backup> on a completed local iPhone backup.

- Arrival: Available when the export finishes.
- Placement: Copy the files into data/location/ and run pnpm ingest:location.
- Ingest: `pnpm ingest:location` (parameters: target `location_ingest` in docs/configuration.md)

### Google Maps Timeline (`google_maps`)

Export Timeline data on the phone, or use an existing Takeout Location History export.

1. On Android, open Settings → Location → Location services → Timeline → Export Timeline data.
2. On iPhone, open Google Maps → profile → Settings → Location & Privacy → Export Timeline data and save to Files.
3. For an older Takeout ZIP, extract the Location History folder with its year subdirectories.

- Arrival: Available when the export finishes.
- Placement: Copy the Timeline JSON or extracted Location History folder into data/google-maps/ and run pnpm ingest:google-maps.
- Ingest: `pnpm ingest:google-maps` (parameters: target `google_maps_ingest` in docs/configuration.md)

