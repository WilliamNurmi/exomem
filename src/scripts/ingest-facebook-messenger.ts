import { PrismaClient } from '@prisma/client';
import { join } from 'path';

import { getTargetParameterRegistry } from '../config/parameter-registry';
import { parseCliArgs, readStringArg } from '../ingestion/core/cli';
import { runIngestion } from '../ingestion/core/run-ingestion';
import { isChatExportFormat } from '../ingestion/chat-exports';
import {
  MESSENGER_DERIVATION,
  createChatExportIngestor,
  FacebookMessengerIngestionConfig,
  facebookMessengerIngestor,
} from '../ingestion/facebook-messenger/ingester';
import { getSourceDefinition } from '../sources/registry';

import { createIngestParameterReader, formatParameterHelpLine, readIngestVectorization } from './ingest-parameters';

const PARAMETER_TARGET_KEY = 'messenger_ingest';
const messengerParameterRegistry = getTargetParameterRegistry(PARAMETER_TARGET_KEY);

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  const read = createIngestParameterReader(PARAMETER_TARGET_KEY, args);
  if (args.has('help')) {
    printHelp();

    return;
  }

  const chatFormat = read.enumValue('chatFormat');
  const chatExportFormat = isChatExportFormat(chatFormat) ? chatFormat : undefined;
  const sourceDirectoryPath =
    chatExportFormat === undefined
      ? read.string('sourceDirectoryPath')
      : (readStringArg(args, 'source-dir') ??
        join(process.env.DATA_DIR ?? 'data', getSourceDefinition(chatExportFormat).dataDirectoryName));
  const chatLocalTimezone = resolveLocalTimezone(read.string('chatLocalTimezone'));
  const importLabel = read.optionalString('importLabel');
  const messengerMetadataArchivePath = read.optionalString('messengerMetadataArchivePath');
  const threadLimit = read.optionalNumber('threadLimit');
  const threadPathPrefix = read.optionalString('threadPathPrefix');
  const threadPathStartAt = read.optionalString('threadPathStartAt');
  const maxMessagesPerThread = read.optionalNumber('maxMessagesPerThread');
  const primaryUserName = read.optionalString('primaryUserName');
  const batchSize = read.number('batchSize');
  const chunkRefreshMode = parseChunkRefreshMode(read.enumValue('chunkRefreshMode'));
  const profile = read.boolean('profile');
  const dryRun = read.boolean('dryRun');

  const ingestionConfig: FacebookMessengerIngestionConfig = {
    sourceDirectoryPath,
    chatExport:
      chatExportFormat === undefined
        ? undefined
        : { format: chatExportFormat, localTimezone: chatLocalTimezone },
    messengerMetadataArchivePath,
    threadLimit,
    threadPathPrefix,
    threadPathStartAt,
    maxMessagesPerThread,
    primaryUserName,
    batchSize,
    ...MESSENGER_DERIVATION,
    chunkRefreshMode,
    vectorization: readIngestVectorization(read),
    profile,
  };

  const prisma = new PrismaClient();

  try {
    const result = await runIngestion(
      prisma,
      chatExportFormat === undefined
        ? facebookMessengerIngestor
        : createChatExportIngestor(chatExportFormat),
      ingestionConfig,
      {
        inputPath: sourceDirectoryPath,
        importLabel,
        dryRun,
      },
    );

    process.stdout.write(
      `${getSourceDefinition(chatFormat).displayName} ingestion completed. Metrics:\n${JSON.stringify(result.metrics, null, 2)}\n`,
    );
  } catch (error) {
    process.stderr.write(`${errorToString(error)}\n`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
};

const printHelp = (): void => {
  const optionLines = messengerParameterRegistry.parameters
    .filter((definition) => definition.cliFlag !== undefined)
    .map(formatParameterHelpLine)
    .join('\n');

  process.stdout.write(`
Usage:
  pnpm exec ts-node src/scripts/ingest-facebook-messenger.ts [options]

Note:
  This ingester currently processes inbox + e2ee_cutover threads
  (your_facebook_activity/messages/{inbox,e2ee_cutover}/**).
  e2ee_cutover threads are expected to have exactly two participants.

Options:
${optionLines}
  --help                               Show this help text
`);
};

const resolveLocalTimezone = (value: string): string =>
  value === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : value;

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
