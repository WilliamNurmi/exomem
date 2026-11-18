import { PrismaClient } from '@prisma/client';

import { getTargetParameterRegistry } from '../config/parameter-registry';
import { parseCliArgs } from '../ingestion/core/cli';
import { runIngestion } from '../ingestion/core/run-ingestion';
import {
  TWITTER_DERIVATION,
  TwitterIngestionConfig,
  twitterIngestor,
} from '../ingestion/twitter/ingester';

import { createIngestParameterReader, formatParameterHelpLine, readIngestVectorization } from './ingest-parameters';

const PARAMETER_TARGET_KEY = 'twitter_ingest';
const twitterParameterRegistry = getTargetParameterRegistry(PARAMETER_TARGET_KEY);

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  const read = createIngestParameterReader(PARAMETER_TARGET_KEY, args);
  if (args.has('help')) {
    printHelp();

    return;
  }

  const sourceDirectoryPath = read.string('sourceDirectoryPath');
  const archivePath = read.optionalString('archivePath');
  const importLabel = read.optionalString('importLabel');
  const batchSize = read.number('batchSize');
  const chunkRefreshMode = parseChunkRefreshMode(read.enumValue('chunkRefreshMode'));
  const profile = read.boolean('profile');
  const dryRun = read.boolean('dryRun');

  const ingestionConfig: TwitterIngestionConfig = {
    sourceDirectoryPath,
    archivePath,
    batchSize,
    ...TWITTER_DERIVATION,
    chunkRefreshMode,
    vectorization: readIngestVectorization(read),
    profile,
  };

  const prisma = new PrismaClient();

  try {
    const result = await runIngestion(prisma, twitterIngestor, ingestionConfig, {
      inputPath: archivePath ?? sourceDirectoryPath,
      importLabel,
      dryRun,
    });

    process.stdout.write(
      `Twitter/X ingestion completed. Metrics:\n${JSON.stringify(result.metrics, null, 2)}\n`,
    );
  } catch (error) {
    process.stderr.write(`${errorToString(error)}\n`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
};

const printHelp = (): void => {
  const optionLines = twitterParameterRegistry.parameters
    .filter((definition) => definition.cliFlag !== undefined)
    .map(formatParameterHelpLine)
    .join('\n');

  process.stdout.write(`
Usage:
  pnpm exec ts-node src/scripts/ingest-twitter.ts [options]

Options:
${optionLines}
  --help                               Show this help text
`);
};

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
