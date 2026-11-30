import { appleMusicInputName } from './apple-music-files';

// Source registry: the single list of personal-data sources Exomem knows about.
// Ingesters take their identity from here, `pnpm sources:status` and
// `project:doctor` report from here, `docs/sources.md` is generated from here,
// and the setup skill reads it (through `pnpm sources:status --json` and
// `pnpm sources:guide <key>`) to walk a new user through exports.

// 'needs-external-tool': Exomem imports it, but producing its input takes a tool Exomem does not ship;
// the source's ingest.requirements names the tool.
export type SourceStatus = 'implemented' | 'needs-external-tool' | 'export-only';

export interface SourceExportPlaybook {
  // One line: what to request and from where.
  readonly summary: string;
  // User-facing steps, in order. Never ask for platform passwords.
  readonly steps: readonly string[];
  // How and when the export arrives.
  readonly arrival: string;
  // Where the files go so ingestion finds them.
  readonly placement: string;
  // What a browser or email tool the user has enabled could do for them, if they say yes.
  readonly automationHint?: string;
}

export type SourcePresenceRule =
  | {
      readonly kind: 'files-in-data-directory';
      readonly fileNamePattern: RegExp;
      readonly recursive: boolean;
    }
  | {
      readonly kind: 'files-in-configured-directory';
      readonly envVar: string;
      readonly fallbackDataSubdirectory: string;
      readonly fileNamePattern: RegExp;
      readonly recursive: boolean;
    };

export interface SourceDefinition {
  readonly key: string;
  readonly displayName: string;
  readonly categoryKey: string;
  readonly description: string;
  readonly status: SourceStatus;
  // Folder under DATA_DIR that holds this source's exports (`data/<name>`, never committed).
  readonly dataDirectoryName: string;
  // Repository-relative Markdown files describing the export and its format (`docs/sources/<name>/`).
  readonly docs: readonly string[];
  readonly exportPlaybook: SourceExportPlaybook;
  readonly ingest?: {
    readonly command: string;
    readonly parameterTarget: string;
    readonly requirements?: string;
  };
  readonly presence: SourcePresenceRule;
}

const zipInDataDirectory: SourcePresenceRule = {
  kind: 'files-in-data-directory',
  fileNamePattern: /\.zip$/iu,
  recursive: false,
};

const exportOnlySource = (input: {
  readonly key: string;
  readonly displayName: string;
  readonly categoryKey: string;
  readonly dataDirectoryName: string;
  readonly summary: string;
  readonly docPath?: string;
}): SourceDefinition => {
  const docPath = input.docPath ?? `docs/sources/${input.dataDirectoryName}/export-options.md`;

  return {
    key: input.key,
    displayName: input.displayName,
    categoryKey: input.categoryKey,
    description: `${input.displayName} export (no ingester yet).`,
    status: 'export-only',
    dataDirectoryName: input.dataDirectoryName,
    docs: [docPath],
    exportPlaybook: {
      summary: input.summary,
      steps: [`Follow the recommended path in ${docPath}.`],
      arrival: `See ${docPath}.`,
      placement: `Keep the raw export unchanged in data/${input.dataDirectoryName}/ so a future ingester can read it.`,
    },
    presence: {
      kind: 'files-in-data-directory',
      fileNamePattern: /^(?!.*\.md$).+/u,
      recursive: false,
    },
  };
};

export const SOURCE_REGISTRY: readonly SourceDefinition[] = [
  {
    key: 'facebook_messenger',
    displayName: 'Facebook Messenger',
    categoryKey: 'messaging',
    description:
      'Messenger message thread ingestion from Meta/Facebook data-export zip archives.',
    status: 'implemented',
    dataDirectoryName: 'facebook',
    docs: ['docs/sources/facebook/facebook-messenger.md', 'docs/sources/facebook/facebook.md'],
    exportPlaybook: {
      summary: 'Request a JSON "Download your information" export from Meta Accounts Center.',
      steps: [
        'Open https://accountscenter.facebook.com/info_and_permissions/dyi/ (Accounts Center → Your information and permissions → Download your information).',
        'Choose Create export, the Facebook profile and Export to device. For a messages-only request, clear preselected categories and select Messages.',
        'Verify JSON, the requested date range (All time for full history) and media quality before submitting. Confirm the provider shows the request as pending.',
      ],
      arrival:
        'Meta notifies you by email and in Accounts Center when the export is ready (minutes to a few days); large accounts arrive as several ZIP parts that stay downloadable for a few days.',
      placement: 'Download every ZIP part unchanged into data/facebook/. Do not unzip them.',
      automationHint:
        'With a browser tool and the user already logged in to Facebook, an agent can open Accounts Center, select the JSON options above and later download the ZIP parts; it must not type the user\'s password.',
    },
    ingest: {
      command: 'pnpm ingest:messenger',
      parameterTarget: 'messenger_ingest',
    },
    presence: zipInDataDirectory,
  },
  {
    key: 'instagram',
    displayName: 'Instagram Direct Messages',
    categoryKey: 'messaging',
    description: 'Direct messages and searchable thread transcripts from an Instagram profile export.',
    status: 'implemented',
    dataDirectoryName: 'instagram',
    docs: ['docs/sources/instagram/instagram.md'],
    exportPlaybook: {
      summary: 'Request a JSON export of the Instagram profile in Meta Accounts Center.',
      steps: [
        'Choose Create export, select the Instagram profile and choose Export to device.',
        'Include Messages or all available information, select All time and JSON, then start the export.',
      ],
      arrival: 'Meta sends a notification when the download is ready.',
      placement: 'Place all unchanged ZIP parts of one export together in data/instagram/.',
    },
    ingest: { command: 'pnpm ingest:instagram', parameterTarget: 'instagram_ingest' },
    presence: zipInDataDirectory,
  },
  {
    key: 'apple_music',
    displayName: 'Apple Music',
    categoryKey: 'media_consumption',
    description: 'Apple Music playback activity and local Music library play counters.',
    status: 'implemented',
    dataDirectoryName: 'apple-music',
    docs: ['docs/sources/apple-music/apple-music.md'],
    exportPlaybook: {
      summary: 'Request Apple Media Services information for account listening history or export local play counters from Music on a Mac.',
      steps: [
        'For account history, sign in at https://privacy.apple.com, request a copy of your data, and select Apple Media Services information.',
        'Download all parts of the account package. Keep the ZIPs intact or extract the Apple Music history and library files together.',
        'For this Mac’s Music library, run pnpm export:apple-music. Allow the terminal to control Music if prompted.',
      ],
      arrival: 'Local snapshots are available immediately. Apple emails when the requested download is ready.',
      placement: 'Keep the account ZIPs, extracted music history files or local snapshots under data/apple-music/.',
    },
    ingest: { command: 'pnpm ingest:apple-music', parameterTarget: 'apple_music_ingest' },
    presence: {
      kind: 'files-in-data-directory',
      fileNamePattern: appleMusicInputName,
      recursive: true,
    },
  },
  {
    key: 'lastfm',
    displayName: 'Last.fm',
    categoryKey: 'media_consumption',
    description: 'Timestamped listening history from Last.fm scrobbles.',
    status: 'implemented',
    dataDirectoryName: 'lastfm',
    docs: ['docs/sources/lastfm/lastfm.md'],
    exportPlaybook: {
      summary: 'Download a Last.fm Stats dataset for your Last.fm account.',
      steps: [
        'Open https://lastfmstats.com, enter your Last.fm username and wait for all pages of scrobbles to load.',
        'Use the dataset export to save the JSON or CSV file. Keep its lastfmstats- filename prefix.',
      ],
      arrival: 'The browser downloads the dataset when you export it.',
      placement: 'Place the downloaded Last.fm Stats JSON or CSV in data/lastfm/.',
    },
    ingest: { command: 'pnpm ingest:lastfm', parameterTarget: 'lastfm_ingest' },
    presence: {
      kind: 'files-in-data-directory',
      fileNamePattern: /^lastfmstats-.+\.(?:json|csv)$/iu,
      recursive: true,
    },
  },
  {
    key: 'spotify',
    displayName: 'Spotify',
    categoryKey: 'media_consumption',
    description: 'Spotify listening and viewing history from downloaded streaming history exports.',
    status: 'implemented',
    dataDirectoryName: 'spotify',
    docs: ['docs/sources/spotify/spotify.md'],
    exportPlaybook: {
      summary: 'Request Extended streaming history from Spotify Account Privacy.',
      steps: ['Open https://www.spotify.com/account/privacy/ and request Extended streaming history. Account data also contains recent plays.', 'Follow the matching request confirmation email and verify the account page shows preparation. The later delivery email links to the download.'],
      arrival: 'Spotify sends a download link by email.',
      placement: 'Place the ZIP or extracted history files in data/spotify/. For multiple accounts, use a stable subdirectory for each account.',
    },
    ingest: { command: 'pnpm ingest:spotify', parameterTarget: 'spotify_ingest' },
    presence: { kind: 'files-in-data-directory', recursive: true, fileNamePattern: /(?:\.zip$|^(?:StreamingHistory|Streaming_History_|endsong_).*\.json$)/iu },
  },
  {
    key: 'twitter',
    displayName: 'Twitter/X',
    categoryKey: 'social',
    description:
      'Official Twitter/X archive ZIP ingestion for tweets, likes, DMs, and local media.',
    status: 'implemented',
    dataDirectoryName: 'twitter',
    docs: ['docs/sources/twitter/twitter.md', 'docs/sources/twitter/export-options.md'],
    exportPlaybook: {
      summary: 'Request the official X account archive.',
      steps: [
        'On x.com open More → Settings and privacy → Your account → Download an archive of your data.',
        'Confirm your identity when X asks and press "Request archive".',
      ],
      arrival:
        'X sends an email and an in-app notification when the archive is ready, usually within a day or two; the download link expires after a few days.',
      placement: 'Download the archive ZIP unchanged into data/twitter/.',
      automationHint:
        'With a browser tool and the user logged in to x.com, an agent can open the archive page and press "Request archive", and later download the ZIP from the same page.',
    },
    ingest: {
      command: 'pnpm ingest:twitter',
      parameterTarget: 'twitter_ingest',
    },
    presence: zipInDataDirectory,
  },
  {
    key: 'roam_research',
    displayName: 'Roam Research',
    categoryKey: 'notes',
    description: 'Roam Research JSON bulk export ingestion.',
    status: 'implemented',
    dataDirectoryName: 'roam',
    docs: ['docs/sources/roam/roam.md'],
    exportPlaybook: {
      summary: 'Export the whole Roam graph as JSON.',
      steps: [
        'Open the graph in Roam, then ••• (top right) → Export All → format JSON → Export All.',
      ],
      arrival: 'Roam downloads a ZIP containing one JSON file immediately.',
      placement: 'Put the downloaded ZIP or the extracted .json file into data/roam/.',
      automationHint:
        'With a browser tool on a logged-in Roam tab, an agent can open the export menu and start the JSON export.',
    },
    ingest: {
      command: 'pnpm ingest:roam',
      parameterTarget: 'roam_ingest',
    },
    presence: {
      kind: 'files-in-data-directory',
      fileNamePattern: /\.(json|zip)$/iu,
      recursive: false,
    },
  },
  {
    key: 'obsidian',
    displayName: 'Obsidian',
    categoryKey: 'notes',
    description: 'Obsidian vault Markdown ingestion.',
    status: 'implemented',
    dataDirectoryName: 'obsidian',
    docs: ['docs/sources/obsidian/obsidian.md', 'docs/obsidian-ingestion.md'],
    exportPlaybook: {
      summary: 'No export needed: Exomem reads the vault folder directly and never modifies it.',
      steps: [
        'Find the vault folder: in Obsidian open the vault switcher (Manage vaults) and choose "Reveal in Finder", or use the folder the vault was created in.',
        'Set OBSIDIAN_VAULT_PATH in .env to that absolute path, or copy/symlink the vault to data/obsidian/.',
      ],
      arrival: 'Immediate.',
      placement:
        'OBSIDIAN_VAULT_PATH in .env (absolute path), otherwise data/obsidian/. Re-running pnpm ingest:obsidian picks up edits incrementally.',
    },
    ingest: {
      command: 'pnpm ingest:obsidian',
      parameterTarget: 'obsidian_ingest',
    },
    presence: {
      kind: 'files-in-configured-directory',
      envVar: 'OBSIDIAN_VAULT_PATH',
      fallbackDataSubdirectory: 'obsidian',
      fileNamePattern: /\.md$/iu,
      recursive: true,
    },
  },
  {
    key: 'apple_voice_memos',
    displayName: 'Apple Voice Memos',
    categoryKey: 'audio',
    description: 'Voice Memos recordings and Apple transcripts from a copied macOS library.',
    status: 'implemented',
    dataDirectoryName: 'apple-voice-memos',
    docs: ['docs/sources/apple-voice-memos/apple-voice-memos.md'],
    exportPlaybook: {
      summary: 'Copy the synced Voice Memos Recordings folder from the Mac.',
      steps: [
        'Open Voice Memos and wait for the recordings to download. Open the transcript for recordings that need one.',
        'Quit Voice Memos and copy the contents of its Recordings folder into an empty snapshot directory. Keep CloudRecordings.db, any SQLite sidecars, and the original audio together.',
        'For audio that needs a fresh transcript, run the on-device Apple Dictation helper described in the source notes.',
      ],
      arrival: 'Once iCloud has downloaded the recordings to the Mac.',
      placement: 'data/apple-voice-memos/CloudRecordings.db with the original audio alongside it',
    },
    ingest: { command: 'pnpm ingest:apple-voice-memos', parameterTarget: 'apple_voice_memos_ingest' },
    presence: { kind: 'files-in-data-directory', fileNamePattern: /^CloudRecordings\.db$/u, recursive: false },
  },
  {
    key: 'personal_recordings',
    displayName: 'Personal Voice Recordings',
    categoryKey: 'audio',
    description:
      'Personal voice memo transcripts ingested from transcript artifacts written by an external transcription pipeline.',
    status: 'needs-external-tool',
    dataDirectoryName: 'recordings',
    docs: ['docs/sources/recordings/recordings.md'],
    exportPlaybook: {
      summary:
        'Import existing transcripts or prepare loose recordings with a local recognizer.',
      steps: [
        'Run a transcriber that writes `*.transcript.json` artifacts in the format described in docs/sources/recordings/recordings.md.',
        'For loose audio and a local recognizer’s timed JSON, use pnpm prepare:recording <audio> <json> <engine> <model>.',
        'Use data/recordings/transcripts/ for handoff files or select their directory with --handoff-dir.',
      ],
      arrival: 'As fast as the transcriber processes audio.',
      placement: 'data/recordings/transcripts/<recording key>.transcript.json',
    },
    ingest: {
      command: 'pnpm ingest:recordings',
      parameterTarget: 'recordings_ingest',
      requirements:
        'Reuse compatible v2 artifacts or prepare selected audio with a local transcriber using the recording guide. Verify one searchable clip before processing the remainder.',
    },
    presence: {
      kind: 'files-in-configured-directory',
      envVar: 'RECORDINGS_HANDOFF_DIR',
      fallbackDataSubdirectory: 'recordings/transcripts',
      fileNamePattern: /\.transcript\.json$/iu,
      recursive: true,
    },
  },
  {
    key: 'whatsapp',
    displayName: 'WhatsApp',
    categoryKey: 'messaging',
    description: 'WhatsApp history from a local iPhone backup or individual exported chat transcripts.',
    status: 'implemented',
    dataDirectoryName: 'whatsapp',
    docs: ['docs/sources/whatsapp/whatsapp.md', 'docs/sources/whatsapp/export-options.md'],
    exportPlaybook: {
      summary: 'Create a local iPhone backup with Apple Devices on Windows or Finder on Mac, or export individual chats from the phone.',
      steps: [
        'Connect and unlock the iPhone, approve Trust on the phone, then select it in Apple Devices or Finder. Under General, use Back Up Now to create the local backup and preserve the owner’s recurring backup preference.',
        'Wait for completion. Under Manage Backups, right-click the backup and choose Show in Explorer or Show in Finder. Run pnpm export:whatsapp "/path/to/backup" on that computer (inside WSL on Windows). Enter any backup password privately in the terminal.',
        'For individual chats on iOS or Android, choose Export chat without media and unzip the transcript.',
      ],
      arrival: 'Available once the local iPhone backup or individual chat export finishes.',
      placement: 'The exporter writes under $DATA_DIR/whatsapp/ios. Run pnpm ingest:whatsapp. To select a separate text export, pass --source-dir=<transcript folder>.',
    },
    ingest: {
      command: 'pnpm ingest:whatsapp',
      parameterTarget: 'messenger_ingest',
    },
    presence: {
      kind: 'files-in-data-directory',
      fileNamePattern: /(?:\.txt$|^snapshot\.json$)/iu,
      recursive: true,
    },
  },
  {
    key: 'telegram',
    displayName: 'Telegram',
    categoryKey: 'messaging',
    description: 'Telegram chat ingestion from the Telegram Desktop JSON export (result.json).',
    status: 'implemented',
    dataDirectoryName: 'telegram',
    docs: ['docs/sources/telegram/telegram.md', 'docs/sources/telegram/export-options.md'],
    exportPlaybook: {
      summary: 'Telegram Desktop → Settings → Advanced → Export Telegram data, in JSON format.',
      steps: [
        'Open Telegram Desktop (Telegram Lite in the Mac App Store) → Settings → Advanced → Export Telegram data.',
        'Select the chat and media types, size limit and "Machine-readable JSON". Include account information to identify your outgoing messages.',
        'Start the export. If Telegram applies a 24-hour delay, return to the same app and confirm the export when it is ready.',
      ],
      arrival: 'Usually minutes; a first export request can be delayed 24 hours for security.',
      placement: 'Keep the complete export folder under data/telegram/ and run pnpm ingest:telegram. For multiple exports, select one per run with --source-dir.',
    },
    ingest: {
      command: 'pnpm ingest:telegram',
      parameterTarget: 'messenger_ingest',
    },
    presence: {
      kind: 'files-in-data-directory',
      fileNamePattern: /^result\.json$/u,
      recursive: true,
    },
  },
  exportOnlySource({
    key: 'signal',
    displayName: 'Signal',
    categoryKey: 'messaging',
    dataDirectoryName: 'signal',
    summary: 'Signal Desktop → Settings → Chats → Export chat history (JSON, media optional).',
  }),
  {
    key: 'apple_messages',
    displayName: 'Apple Messages',
    categoryKey: 'messaging',
    description: 'Apple Messages (iMessage and SMS) from a Mac Messages library or a completed iPhone backup.',
    status: 'implemented',
    dataDirectoryName: 'apple-messages',
    docs: ['docs/sources/apple-messages/apple-messages.md', 'docs/sources/apple-messages/export-options.md'],
    exportPlaybook: {
      summary: 'Snapshot a synced Mac Messages library or extract Messages from a completed local iPhone backup.',
      steps: [
        'On the Mac, enable Messages in iCloud and let it finish syncing so chat.db holds the whole history.',
        'Give the terminal Full Disk Access if needed, then run pnpm export:apple-messages.',
        'For an existing iPhone backup, run pnpm export:iphone apple-messages <backup> and use the printed import path.',
      ],
      arrival: 'Immediate.',
      placement: 'Run pnpm ingest:apple-messages. The exporter writes under $DATA_DIR/apple-messages/. Select a particular snapshot or copied chat.db with --source-dir.',
    },
    ingest: {
      command: 'pnpm ingest:apple-messages',
      parameterTarget: 'messenger_ingest',
    },
    presence: {
      kind: 'files-in-data-directory',
      fileNamePattern: /^chat\.db$/u,
      recursive: true,
    },
  },
  exportOnlySource({
    key: 'discord',
    displayName: 'Discord',
    categoryKey: 'messaging',
    dataDirectoryName: 'discord',
    summary:
      'User Settings → Data & Privacy → Request your data; Discord emails a ZIP of JSON within days (up to 30).',
  }),
  exportOnlySource({
    key: 'snapchat',
    displayName: 'Snapchat',
    categoryKey: 'social',
    dataDirectoryName: 'snapchat',
    summary: 'accounts.snapchat.com → My Data, all categories and all time; download the ZIP when ready.',
  }),
  {
    key: 'apple_notes',
    displayName: 'Apple Notes',
    categoryKey: 'notes',
    description: 'Apple Notes ingestion from a Markdown export, one file per note.',
    status: 'implemented',
    dataDirectoryName: 'apple-notes',
    docs: ['docs/sources/apple-notes/apple-notes.md', 'docs/sources/apple-notes/export-options.md'],
    exportPlaybook: {
      summary: 'No official bulk export; a local macOS exporter writes one Markdown file per note.',
      steps: [
        'Export the notes to Markdown with a local exporter (see docs/sources/apple-notes/export-options.md), keeping the folder structure.',
      ],
      arrival: 'Immediate.',
      placement: 'Put the exported folders of .md files into data/apple-notes/export/ (or set APPLE_NOTES_EXPORT_PATH). Then run pnpm ingest:apple-notes.',
    },
    ingest: {
      command: 'pnpm ingest:apple-notes',
      parameterTarget: 'obsidian_ingest',
    },
    presence: {
      kind: 'files-in-configured-directory',
      envVar: 'APPLE_NOTES_EXPORT_PATH',
      fallbackDataSubdirectory: 'apple-notes/export',
      fileNamePattern: /\.md$/iu,
      recursive: true,
    },
  },
  {
    key: 'notion',
    displayName: 'Notion',
    categoryKey: 'notes',
    description: 'Notion workspace ingestion from the "Markdown & CSV" export.',
    status: 'implemented',
    dataDirectoryName: 'notion',
    docs: ['docs/sources/notion/notion.md', 'docs/sources/notion/export-options.md'],
    exportPlaybook: {
      summary: 'Settings → Workspace → General → Export all workspace content, as Markdown & CSV.',
      steps: [
        'In Notion open Settings → Workspace → General → "Export all workspace content".',
        'Choose "Markdown & CSV", include subpages, and create folders for subpages.',
        'Download the ZIP from the email or the in-app notification.',
      ],
      arrival: 'Minutes for small workspaces; large ones arrive by email link.',
      placement: 'Unzip the export into data/notion/export/ (or set NOTION_EXPORT_PATH). Then run pnpm ingest:notion. Pages are read as notes; database CSV files are kept but not read.',
    },
    ingest: {
      command: 'pnpm ingest:notion',
      parameterTarget: 'obsidian_ingest',
    },
    presence: {
      kind: 'files-in-configured-directory',
      envVar: 'NOTION_EXPORT_PATH',
      fallbackDataSubdirectory: 'notion/export',
      fileNamePattern: /\.md$/iu,
      recursive: true,
    },
  },
  exportOnlySource({
    key: 'evernote',
    displayName: 'Evernote',
    categoryKey: 'notes',
    dataDirectoryName: 'evernote',
    summary: 'The open-source evernote-backup CLI syncs the account and exports one ENEX file per notebook.',
  }),
  {
    key: 'location_log',
    displayName: 'Location Log (iOS)',
    categoryKey: 'location',
    dataDirectoryName: 'location',
    status: 'implemented',
    description: 'Recorded GPS observations from Location Log JSON exports and GPX tracks.',
    docs: ['docs/sources/location/location.md'],
    exportPlaybook: {
      summary: 'Export GPS history from Location Log as JSON or GPX.',
      steps: ['Choose the desired time range in Location Log and save the JSON or GPX export, or run pnpm export:iphone location <backup> on a completed local iPhone backup.'],
      arrival: 'Available when the export finishes.',
      placement: 'Copy the files into data/location/ and run pnpm ingest:location.',
    },
    ingest: { command: 'pnpm ingest:location', parameterTarget: 'location_ingest' },
    presence: {
      kind: 'files-in-data-directory',
      fileNamePattern: /\.(?:json|gpx)$/iu,
      recursive: false,
    },
  },
  {
    key: 'google_maps',
    displayName: 'Google Maps Timeline',
    categoryKey: 'location',
    dataDirectoryName: 'google-maps',
    status: 'implemented',
    description: 'Timestamped positions and route points from Google Maps Timeline and Takeout JSON.',
    docs: ['docs/sources/google-maps/google-maps.md'],
    exportPlaybook: {
      summary: 'Export Timeline data on the phone, or use an existing Takeout Location History export.',
      steps: [
        'On Android, open Settings → Location → Location services → Timeline → Export Timeline data.',
        'On iPhone, open Google Maps → profile → Settings → Location & Privacy → Export Timeline data and save to Files.',
        'For an older Takeout ZIP, extract the Location History folder with its year subdirectories.',
      ],
      arrival: 'Available when the export finishes.',
      placement: 'Copy the Timeline JSON or extracted Location History folder into data/google-maps/ and run pnpm ingest:google-maps.',
    },
    ingest: { command: 'pnpm ingest:google-maps', parameterTarget: 'google_maps_ingest' },
    presence: {
      kind: 'files-in-data-directory',
      fileNamePattern: /^(?!settings\.json$).+\.json$/iu,
      recursive: true,
    },
  },
];

export const getSourceDefinition = (key: string): SourceDefinition => {
  const definition = SOURCE_REGISTRY.find((candidate) => candidate.key === key);

  if (definition === undefined) {
    throw new Error(
      `Unknown source "${key}". Known sources: ${SOURCE_REGISTRY.map((candidate) => candidate.key).join(', ')}.`,
    );
  }

  return definition;
};

export const listImportableSources = (): readonly SourceDefinition[] =>
  SOURCE_REGISTRY.filter((definition) => definition.status !== 'export-only');
