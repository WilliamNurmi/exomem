import { PrismaClient } from '@prisma/client';

import { getTargetParameterRegistry } from '../config/parameter-registry';
import { parseCliArgs } from '../ingestion/core/cli';
import { runIngestion } from '../ingestion/core/run-ingestion';
import { ROAM_DERIVATION, roamIngestor } from '../ingestion/roam/ingester';
import { RoamIngestionConfig } from '../ingestion/roam/types';

import { createIngestParameterReader, formatParameterHelpLine, readIngestVectorization } from './ingest-parameters';

const PARAMETER_TARGET_KEY = 'roam_ingest';
const roamParameterRegistry = getTargetParameterRegistry(PARAMETER_TARGET_KEY);

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  const read = createIngestParameterReader(PARAMETER_TARGET_KEY, args);
  if (args.has('help')) {
    printHelp();

    return;
  }

  const sourceDirectoryPath = read.string('sourceDirectoryPath');
  const exportFilePath = read.optionalString('exportFilePath');
  const fileNameContains = read.optionalString('fileNameContains');
  const importLabel = read.optionalString('importLabel');
  const pageLimit = read.optionalNumber('pageLimit');
  const blockLimit = read.optionalNumber('blockLimit');
  const batchSize = read.number('batchSize');
  const chunkRefreshMode = parseChunkRefreshMode(read.enumValue('chunkRefreshMode'));
  const profile = read.boolean('profile');
  const dryRun = read.boolean('dryRun');

  const ingestionConfig: RoamIngestionConfig = {
    sourceDirectoryPath,
    exportFilePath,
    fileNameContains,
    importLabel,
    pageLimit,
    blockLimit,
    batchSize,
    ...ROAM_DERIVATION,
    chunkRefreshMode,
    vectorization: readIngestVectorization(read),
    profile,
  };

  const prisma = new PrismaClient();

  try {
    const result = await runIngestion(prisma, roamIngestor, ingestionConfig, {
      inputPath: exportFilePath ?? sourceDirectoryPath,
      importLabel,
      dryRun,
    });

    process.stdout.write(
      `Roam ingestion completed. Metrics:\n${JSON.stringify(result.metrics, null, 2)}\n`,
    );
  } catch (error) {
    process.stderr.write(`${errorToString(error)}\n`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
};

const printHelp = (): void => {
  const optionLines = roamParameterRegistry.parameters
    .filter((definition) => definition.cliFlag !== undefined)
    .map(formatParameterHelpLine)
    .join('\n');

  process.stdout.write(`
Usage:
  pnpm exec ts-node src/scripts/ingest-roam.ts [options]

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
