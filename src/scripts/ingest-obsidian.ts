import { PrismaClient } from '@prisma/client';
import { join } from 'path';

import { getTargetParameterRegistry } from '../config/parameter-registry';
import { parseCliArgs, readStringArg } from '../ingestion/core/cli';
import { runIngestion } from '../ingestion/core/run-ingestion';
import {
  isNotesExportFormat,
  NotesExportFormat,
  stageNotionExport,
} from '../ingestion/notes-exports';
import { OBSIDIAN_DERIVATION, createNotesExportIngestor, obsidianIngestor } from '../ingestion/obsidian/ingester';
import { ObsidianIngestionConfig } from '../ingestion/obsidian/types';
import { getSourceDefinition } from '../sources/registry';

import { createIngestParameterReader, formatParameterHelpLine, readIngestVectorization } from './ingest-parameters';

const PARAMETER_TARGET_KEY = 'obsidian_ingest';
const obsidianParameterRegistry = getTargetParameterRegistry(PARAMETER_TARGET_KEY);

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  const read = createIngestParameterReader(PARAMETER_TARGET_KEY, args);
  if (args.has('help')) {
    printHelp();

    return;
  }

  const notesFormat = read.enumValue('notesFormat');
  const notesExportFormat = isNotesExportFormat(notesFormat) ? notesFormat : undefined;
  // The Obsidian env defaults (OBSIDIAN_VAULT_PATH, OBSIDIAN_VAULT_KEY) must not
  // leak into another source, so export formats only honour explicit flags.
  const notesPath =
    notesExportFormat === undefined
      ? read.string('vaultPath')
      : (readStringArg(args, 'vault-path') ??
        resolveNotesExportDefaultPath(notesExportFormat));
  const vaultKey =
    notesExportFormat === undefined
      ? read.string('vaultKey')
      : (readStringArg(args, 'vault-key') ?? `${notesExportFormat}_notes`);
  const vaultPath =
    notesExportFormat === 'notion'
      ? (
          await stageNotionExport({
            exportPath: notesPath,
            stagingPath:
              read.optionalString('notesStagingPath') ??
              `${notesPath.replace(/\/+$/u, '')}.exomem-vault`,
          })
        ).stagingPath
      : notesPath;
  const importLabel = read.optionalString('importLabel');
  const includeGlobs = parseCommaSeparatedList(read.string('includeGlobs'));
  const excludeGlobs = parseCommaSeparatedList(read.string('excludeGlobs'));
  const honorObsidianIgnoreFilters = read.boolean('honorObsidianIgnoreFilters');
  const includeLlmWiki = read.boolean('includeLlmWiki');
  const llmOwnedPathPrefixes = parseCommaSeparatedList(
    notesExportFormat === undefined
      ? read.string('llmOwnedPathPrefixes')
      : (readStringArg(args, 'llm-owned-path-prefixes') ?? ''),
  );
  const includeExomemGenerated = read.boolean('includeExomemGenerated');
  const includeAttachments = read.boolean('includeAttachments');
  const includeUnreferencedAttachments = read.boolean('includeUnreferencedAttachments');
  const noteLimit = read.optionalNumber('noteLimit');
  const fileLimit = read.optionalNumber('fileLimit');
  const batchSize = read.number('batchSize');
  const localTimezone = resolveLocalTimezone(read.string('localTimezone'));
  const failOnFileChangeDuringRead = read.boolean('failOnFileChangeDuringRead');
  const chunkRefreshMode = parseChunkRefreshMode(read.enumValue('chunkRefreshMode'));
  const profile = read.boolean('profile');
  const dryRun = read.boolean('dryRun');
  const ingestionConfig: ObsidianIngestionConfig = {
    vaultPath,
    vaultKey,
    importLabel,
    includeGlobs,
    excludeGlobs,
    honorObsidianIgnoreFilters,
    includeLlmWiki,
    llmOwnedPathPrefixes,
    includeExomemGenerated,
    includeAttachments,
    includeUnreferencedAttachments,
    noteLimit,
    fileLimit,
    batchSize,
    localTimezone,
    failOnFileChangeDuringRead,
    chunkRefreshMode,
    ...OBSIDIAN_DERIVATION,
    vectorization: readIngestVectorization(read),
    profile,
  };
  const prisma = new PrismaClient();

  try {
    const ingestor =
      notesExportFormat === undefined ? obsidianIngestor : createNotesExportIngestor(notesExportFormat);
    const result = await runIngestion(prisma, ingestor, ingestionConfig, {
      inputPath: vaultPath,
      importLabel,
      dryRun,
    });

    process.stdout.write(
      `${getSourceDefinition(notesFormat).displayName} ingestion completed. Metrics:\n${JSON.stringify(result.metrics, null, 2)}\n`,
    );
  } catch (error) {
    process.stderr.write(`${errorToString(error)}\n`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
};

const NOTES_EXPORT_PATH_ENV_VARS: Readonly<Record<NotesExportFormat, string>> = {
  notion: 'NOTION_EXPORT_PATH',
  apple_notes: 'APPLE_NOTES_EXPORT_PATH',
};
const NOTES_EXPORT_SUBDIRECTORY = 'export';

// data/<source>/ also holds the source's documentation, so exports live one level down.
const resolveNotesExportDefaultPath = (format: NotesExportFormat): string =>
  firstDefinedString([process.env[NOTES_EXPORT_PATH_ENV_VARS[format]]]) ??
  join(
    process.env.DATA_DIR ?? 'data',
    getSourceDefinition(format).dataDirectoryName,
    NOTES_EXPORT_SUBDIRECTORY,
  );

const printHelp = (): void => {
  const optionLines = obsidianParameterRegistry.parameters
    .filter((definition) => definition.cliFlag !== undefined)
    .map(formatParameterHelpLine)
    .join('\n');

  process.stdout.write(`
Usage:
  pnpm exec ts-node src/scripts/ingest-obsidian.ts [options]

Options:
${optionLines}
  --help                               Show this help text
`);
};

const parseCommaSeparatedList = (value: string): readonly string[] =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);

const resolveLocalTimezone = (value: string): string =>
  value === 'local'
    ? Intl.DateTimeFormat().resolvedOptions().timeZone
    : value;

const firstDefinedString = (
  values: readonly (string | undefined)[],
): string | undefined =>
  values.find((value) => value !== undefined && value.trim().length > 0);

const parseChunkRefreshMode = (value: string): 'changed' | 'all' => {
  if (value === 'changed' || value === 'all') {
    return value;
  }

  throw new Error(
    `Invalid --chunk-refresh-mode value "${value}". Expected changed|all.`,
  );
};

const errorToString = (error: unknown): string => {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  return String(error);
};

void main();
