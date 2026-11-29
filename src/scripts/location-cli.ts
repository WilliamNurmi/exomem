import { PrismaClient } from '@prisma/client';

import { getTargetParameterRegistry } from '../config/parameter-registry';
import { parseCliArgs } from '../ingestion/core/cli';
import { runIngestion } from '../ingestion/core/run-ingestion';
import { LocationIngestor } from '../ingestion/location/ingester';
import { getSourceDefinition } from '../sources/registry';

import { createIngestParameterReader, formatParameterHelpLine } from './ingest-parameters';

const run = async (ingestor: LocationIngestor): Promise<void> => {
  const entry = getSourceDefinition(ingestor.sourceKey).ingest;
  if (!entry) throw new Error(`Missing ingest command for ${ingestor.sourceKey}.`);
  const target = entry.parameterTarget;
  const args = parseCliArgs(process.argv.slice(2));
  const read = createIngestParameterReader(target, args);
  if (args.has('help')) {
    const options = getTargetParameterRegistry(target)
      .parameters.map(formatParameterHelpLine)
      .join('\n');
    process.stdout.write(`Usage: ${entry.command} [options]\n${options}\n`);
    return;
  }
  const inputPath = read.string('inputPath');
  const prisma = new PrismaClient();
  try {
    const result = await runIngestion(
      prisma,
      ingestor,
      { inputPath },
      { inputPath, dryRun: read.boolean('dryRun') }
    );
    process.stdout.write(`${JSON.stringify(result.metrics, null, 2)}\n`);
  } finally {
    await prisma.$disconnect();
  }
};

export const runLocationCli = (ingestor: LocationIngestor): void => {
  void run(ingestor).catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
};
