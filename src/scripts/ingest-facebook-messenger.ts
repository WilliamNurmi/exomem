import { PrismaClient } from '@prisma/client';
import { join } from 'path';

import { getTargetParameterRegistry } from '../config/parameter-registry';
import { parseCliArgs, readStringArg } from '../ingestion/core/cli';
import { createTelegramIngestor } from '../ingestion/telegram/ingester';
import { appleMessagesIngestor } from '../ingestion/apple-messages/ingester';
import { whatsAppBackupIngestor } from '../ingestion/whatsapp/ingester';
import { findSnapshot } from '../ingestion/whatsapp/snapshot';
import { runIngestion } from '../ingestion/core/run-ingestion';
import { isChatExportFormat, type ChatExportFormat } from '../ingestion/chat-exports';
import {
  MESSENGER_DERIVATION,
  createChatExportIngestor,
  FacebookMessengerIngestionConfig,
  facebookMessengerIngestor,
} from '../ingestion/facebook-messenger/ingester';
import { discoverMessengerArchive } from '../ingestion/facebook-messenger/archive';
import { loadConversationFiles } from '../ingestion/facebook-messenger/load';
import {
  readMessengerThreadIds,
  reviewMessengerThreads,
} from '../ingestion/facebook-messenger/thread-review';
import { getSourceDefinition } from '../sources/registry';

import { createIngestParameterReader, formatParameterHelpLine, readIngestVectorization } from './ingest-parameters';

const PARAMETER_TARGET_KEY = 'messenger_ingest';
const messengerParameterRegistry = getTargetParameterRegistry(PARAMETER_TARGET_KEY);

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  const read = createIngestParameterReader(PARAMETER_TARGET_KEY, args);
  if (args.has('help')) {
    printHelp(read.enumValue('chatFormat'));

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
  const listThreads = read.boolean('listMessengerThreads');
  const idsFile = read.optionalString('messengerThreadIdsFile');
  if (chatExportFormat !== undefined && (listThreads || idsFile !== undefined)) {
    throw new Error('--list-threads and --thread-ids-file apply to Facebook Messenger ZIP exports.');
  }
  const primaryUserName = read.optionalString('primaryUserName');
  if (listThreads) {
    const archive = await discoverMessengerArchive(
      sourceDirectoryPath,
      messengerMetadataArchivePath,
      'all',
    );
    const review = reviewMessengerThreads(await loadConversationFiles(archive), primaryUserName);
    process.stdout.write(`${JSON.stringify(review)}\n`);
    return;
  }
  const messengerThreadIds =
    idsFile === undefined ? undefined : await readMessengerThreadIds(idsFile);
  const threadLimit = read.optionalNumber('threadLimit');
  const threadPathPrefix = read.optionalString('threadPathPrefix');
  const threadPathStartAt = read.optionalString('threadPathStartAt');
  const batchSize = read.number('batchSize');
  const chunkRefreshMode = parseChunkRefreshMode(read.enumValue('chunkRefreshMode'));
  const profile = read.boolean('profile');
  const dryRun = read.boolean('dryRun');

  const ingestionConfig: FacebookMessengerIngestionConfig = {
    sourceDirectoryPath,
    chatLocalTimezone,
    chatExport:
      chatExportFormat !== 'whatsapp'
        ? undefined
        : { format: chatExportFormat, localTimezone: chatLocalTimezone },
    messengerMetadataArchivePath,
    messengerThreadIds,
    threadLimit,
    threadPathPrefix,
    threadPathStartAt,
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
      selectChatIngestor(chatExportFormat, sourceDirectoryPath),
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

const selectChatIngestor = (format: ChatExportFormat | undefined, directory: string) => {
  if (format === undefined) return facebookMessengerIngestor;
  if (format === 'telegram') return createTelegramIngestor(() => new PrismaClient());
  if (format === 'apple_messages') return appleMessagesIngestor;
  if (findSnapshot(directory)) return whatsAppBackupIngestor;
  return createChatExportIngestor(format);
};

const printHelp = (format: string): void => {
  if (format === 'telegram') {
    process.stdout.write('Usage: pnpm ingest:telegram [--source-dir=<Desktop JSON export or result.json>] [--chat-local-timezone=<IANA timezone>] [--dry-run]\n');
    return;
  }
  if (format === 'apple_messages') {
    process.stdout.write('Usage: pnpm ingest:apple-messages [--source-dir=<snapshot or copied chat.db>] [--primary-user-name=<name>] [--dry-run]\nRun pnpm export:apple-messages to snapshot a synced Mac library.\n');
    return;
  }
  if (format === 'whatsapp') {
    process.stdout.write(`Usage: pnpm ingest:whatsapp [options]
Stage a completed iPhone backup with pnpm export:whatsapp "/path/to/Finder backup".
To import individual text chats, pass --source-dir="/path/to/chat exports".
Use --dry-run to preview the import. For local embeddings, point --embedding-endpoint at your local service.
The WhatsApp source guide lists the backup layout and the timezone and owner options for text exports.
  docs/sources/whatsapp/whatsapp.md
`);
    return;
  }
  const optionLines = messengerParameterRegistry.parameters
    .filter((definition) => definition.cliFlag !== undefined)
    .map(formatParameterHelpLine)
    .join('\n');

  process.stdout.write(`
Usage:
  pnpm exec ts-node src/scripts/ingest-facebook-messenger.ts [options]

Note:
  Default folders are inbox and e2ee_cutover. Use --list-threads to review all conversation folders,
  then --thread-ids-file to import exactly the selected threads across folders.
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
