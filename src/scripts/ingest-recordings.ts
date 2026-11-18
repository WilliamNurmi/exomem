import { PrismaClient } from '@prisma/client';

import { getTargetParameterRegistry } from '../config/parameter-registry';
import { parseCliArgs } from '../ingestion/core/cli';
import { runIngestion } from '../ingestion/core/run-ingestion';
import { RECORDINGS_DERIVATION, recordingsIngestor } from '../ingestion/recordings/ingester';
import { RecordingsIngestionConfig } from '../ingestion/recordings/types';

import { createIngestParameterReader, formatParameterHelpLine, readIngestVectorization } from './ingest-parameters';

const PARAMETER_TARGET_KEY = 'recordings_ingest';
const recordingsParameterRegistry = getTargetParameterRegistry(PARAMETER_TARGET_KEY);

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  const read = createIngestParameterReader(PARAMETER_TARGET_KEY, args);
  if (args.has('help')) {
    printHelp();

    return;
  }

  const handoffDir = read.string('handoffDir');
  const audioRootDir = read.string('audioRootDir');
  const localTimezone = resolveLocalTimezone(read.string('localTimezone'));
  const authorPersonId = read.optionalString('authorPersonId');
  const importLabel = read.optionalString('importLabel');
  const artifactLimit = read.optionalNumber('artifactLimit');
  const batchSize = read.number('batchSize');
  const chunkRefreshMode = parseChunkRefreshMode(read.enumValue('chunkRefreshMode'));
  const detectVaultReferences = read.boolean('detectVaultReferences');
  const dryRun = read.boolean('dryRun');
  const ingestionConfig: RecordingsIngestionConfig = {
    handoffDir,
    audioRootDir,
    localTimezone,
    authorPersonId,
    importLabel,
    artifactLimit,
    batchSize,
    chunkRefreshMode,
    detectVaultReferences,
    ...RECORDINGS_DERIVATION,
    vectorization: readIngestVectorization(read),
  };
  const prisma = new PrismaClient();

  try {
    const result = await runIngestion(prisma, recordingsIngestor, ingestionConfig, {
      inputPath: handoffDir,
      importLabel,
      dryRun,
    });

    process.stdout.write(
      `Recordings ingestion completed. Metrics:\n${JSON.stringify(result.metrics, null, 2)}\n`,
    );
  } catch (error) {
    process.stderr.write(`${errorToString(error)}\n`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
};

const printHelp = (): void => {
  const optionLines = recordingsParameterRegistry.parameters
    .filter((definition) => definition.cliFlag !== undefined)
    .map(formatParameterHelpLine)
    .join('\n');

  process.stdout.write(`
Usage:
  pnpm ingest:recordings [-- options]

Options:
${optionLines}
  --help                               Show this help text
`);
};

const resolveLocalTimezone = (value: string): string =>
  value === 'local'
    ? Intl.DateTimeFormat().resolvedOptions().timeZone
    : value;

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
