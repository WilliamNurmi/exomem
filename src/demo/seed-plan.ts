import {
  DEMO_AUDIO_ROOT_DIR,
  DEMO_IMPORT_LABEL,
  DEMO_LOCAL_TIMEZONE,
  DEMO_OBSIDIAN_VAULT_KEY,
  DEMO_OWNER_NAME,
  DemoCorpusPaths,
  StagedDemoMessengerArchive,
} from './corpus';

export interface DemoIngestStep {
  readonly packageScript: string;
  readonly args: readonly string[];
}

export interface DemoIngestPlanInput {
  readonly paths: DemoCorpusPaths;
  readonly messengerArchive: StagedDemoMessengerArchive;
  readonly appleMessagesDatabasePath: string;
  readonly notionStagingDirectory: string;
  readonly deterministicEmbeddings: boolean;
}

// Order matters: Messenger marks the primary user that recordings are attributed
// to, and Obsidian daily notes must exist before recordings look for 🎧 links.
export const buildDemoIngestPlan = (input: DemoIngestPlanInput): readonly DemoIngestStep[] => {
  const embeddingArgs = input.deterministicEmbeddings ? ['--embedding-backend-type=deterministic'] : [];
  const importLabelArg = `--import-label=${DEMO_IMPORT_LABEL}`;

  const chatExportStep = (packageScript: string, exportPath: string): DemoIngestStep => ({
    packageScript,
    args: [
      `--source-dir=${exportPath}`,
      `--primary-user-name=${DEMO_OWNER_NAME}`,
      `--chat-local-timezone=${DEMO_LOCAL_TIMEZONE}`,
      importLabelArg,
      ...embeddingArgs,
    ],
  });
  const notesExportStep = (
    packageScript: string,
    exportPath: string,
    extraArgs: readonly string[] = [],
  ): DemoIngestStep => ({
    packageScript,
    args: [
      `--vault-path=${exportPath}`,
      `--local-timezone=${DEMO_LOCAL_TIMEZONE}`,
      ...extraArgs,
      importLabelArg,
      ...embeddingArgs,
    ],
  });

  return [
    {
      packageScript: 'ingest:messenger',
      args: [
        `--source-dir=${input.messengerArchive.sourceDirectory}`,
        `--metadata-archive-path=${input.messengerArchive.archivePath}`,
        `--primary-user-name=${DEMO_OWNER_NAME}`,
        importLabelArg,
        ...embeddingArgs,
      ],
    },
    {
      packageScript: 'ingest:obsidian',
      args: [
        `--vault-path=${input.paths.obsidianVaultDirectory}`,
        `--vault-key=${DEMO_OBSIDIAN_VAULT_KEY}`,
        '--llm-owned-path-prefixes=',
        `--local-timezone=${DEMO_LOCAL_TIMEZONE}`,
        importLabelArg,
        ...embeddingArgs,
      ],
    },
    {
      packageScript: 'ingest:recordings',
      args: [
        `--handoff-dir=${input.paths.recordingsHandoffDirectory}`,
        `--audio-root-dir=${DEMO_AUDIO_ROOT_DIR}`,
        `--local-timezone=${DEMO_LOCAL_TIMEZONE}`,
        importLabelArg,
        ...embeddingArgs,
      ],
    },
    chatExportStep('ingest:whatsapp', input.paths.whatsAppExportDirectory),
    chatExportStep('ingest:telegram', input.paths.telegramExportDirectory),
    chatExportStep('ingest:apple-messages', input.appleMessagesDatabasePath),
    notesExportStep('ingest:notion', input.paths.notionExportDirectory, [
      `--notes-staging-path=${input.notionStagingDirectory}`,
    ]),
    notesExportStep('ingest:apple-notes', input.paths.appleNotesExportDirectory),
    { packageScript: 'ingest:apple-music', args: [`--source-dir=${input.paths.appleMusicExportDirectory}`, importLabelArg, ...embeddingArgs] },
    { packageScript: 'ingest:lastfm', args: [`--source-dir=${input.paths.lastfmExportDirectory}`, importLabelArg, ...embeddingArgs] },
    { packageScript: 'ingest:spotify', args: [`--source-dir=${input.paths.spotifyExportDirectory}`, importLabelArg, ...embeddingArgs] },
  ];
};
