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
        'Choose "Download or transfer information", pick the Facebook profile, then "All available information" (or at least Messages).',
        'Set format to JSON, media quality as you prefer, date range "All time", and create the files.',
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
        'Ingests transcript artifacts produced by a separate transcription pipeline, not raw audio.',
      steps: [
        'Run a transcriber that writes `*.transcript.json` artifacts in the format described in docs/sources/recordings/recordings.md.',
        'Point it at data/recordings/transcripts/ (or set the handoff directory with --handoff-dir).',
      ],
      arrival: 'As fast as the transcriber processes audio.',
      placement: 'data/recordings/transcripts/<YYYY-MM-DD>/<HH-MM-SS>.transcript.json',
    },
    ingest: {
      command: 'pnpm ingest:recordings',
      parameterTarget: 'recordings_ingest',
      requirements:
        'Exomem does not transcribe audio: this needs a transcription pipeline that writes the artifacts described in docs/sources/recordings/recordings.md. Skip this source unless one already runs.',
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
    description: 'WhatsApp chat ingestion from the in-app "Export chat" text files.',
    status: 'implemented',
    dataDirectoryName: 'whatsapp',
    docs: ['docs/sources/whatsapp/whatsapp.md', 'docs/sources/whatsapp/export-options.md'],
    exportPlaybook: {
      summary: 'Export each chat from the WhatsApp app ("Export chat", without media) and unzip the result.',
      steps: [
        'In WhatsApp open a chat → the contact or group name → "Export chat" → "Without media".',
        'Save or send the file to this computer; iOS produces a ZIP holding _chat.txt, Android a "WhatsApp Chat with <name>.txt".',
        'Repeat for every chat worth keeping. Whole-account history needs a device backup instead (docs/sources/whatsapp/export-options.md).',
      ],
      arrival: 'Immediate, one chat at a time.',
      placement: 'Unzip into data/whatsapp/, one folder or .txt file per chat; the chat title comes from the file or folder name. Then run pnpm ingest:whatsapp --primary-user-name="<your name as it appears in the chats>".',
    },
    ingest: {
      command: 'pnpm ingest:whatsapp',
      parameterTarget: 'messenger_ingest',
    },
    presence: {
      kind: 'files-in-data-directory',
      fileNamePattern: /\.txt$/iu,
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
        'Open Telegram Desktop (not the phone app) → Settings → Advanced → Export Telegram data.',
        'Tick the chat types to include, untick media, and choose "Machine-readable JSON".',
        'Start the export; Telegram may ask to confirm it from another device first.',
      ],
      arrival: 'Usually minutes; a first export request can be delayed 24 hours for security.',
      placement: 'Move the export folder (it contains result.json) into data/telegram/. Then run pnpm ingest:telegram --primary-user-name="<your Telegram name>".',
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
    description: 'Apple Messages (iMessage and SMS) ingestion from a copy of the macOS chat.db database.',
    status: 'implemented',
    dataDirectoryName: 'apple-messages',
    docs: ['docs/sources/apple-messages/apple-messages.md', 'docs/sources/apple-messages/export-options.md'],
    exportPlaybook: {
      summary: 'No Apple export exists; copy ~/Library/Messages/chat.db from a Mac that has synced the full history.',
      steps: [
        'On the Mac, enable Messages in iCloud and let it finish syncing so chat.db holds the whole history.',
        'Give the terminal Full Disk Access (System Settings → Privacy & Security), then copy ~/Library/Messages/chat.db (with chat.db-wal and chat.db-shm when present) while Messages is closed.',
      ],
      arrival: 'Immediate.',
      placement: 'Put the copied chat.db into data/apple-messages/. Then run pnpm ingest:apple-messages --primary-user-name="<your name>". People appear by phone number or email address, since chat.db holds no contact names.',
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
    ...exportOnlySource({
      key: 'location_log',
      displayName: 'Location Log (iOS)',
      categoryKey: 'location',
      dataDirectoryName: 'location',
      summary: 'Export the GPS history JSON from the Location Log iOS app.',
      docPath: 'docs/sources/location/location.md',
    }),
    presence: {
      kind: 'files-in-data-directory',
      fileNamePattern: /\.json$/iu,
      recursive: false,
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
