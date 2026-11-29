import { PrismaClient } from '@prisma/client';

import { getTargetParameterRegistry } from '../config/parameter-registry';
import { parseCliArgs } from '../ingestion/core/cli';
import { runIngestion } from '../ingestion/core/run-ingestion';
import { SourceIngestor } from '../ingestion/core/types';
import { VectorizationService } from '../ingestion/vectorization/types';
import { createVectorizationFromConfig } from '../ingestion/vectorization';
import {
  createIngestParameterReader,
  formatParameterHelpLine,
  readIngestVectorization,
} from './ingest-parameters';

export async function runVectorizedExportCli(
  key: string,
  createIngestor: (
    service: VectorizationService,
    createClient: () => PrismaClient
  ) => SourceIngestor<{ readonly sourceDirectoryPath: string; readonly modelKey: string }>
) {
  const args = parseCliArgs(process.argv.slice(2));
  const target = `${key.replace(/-/gu, '_')}_ingest`;
  if (args.has('help')) {
    const options = getTargetParameterRegistry(target)
      .parameters.map(formatParameterHelpLine)
      .join('\n');
    process.stdout.write(`Usage: pnpm ingest:${key} [options]\n${options}\n`);
    return;
  }
  const read = createIngestParameterReader(target, args);
  const { backend } = readIngestVectorization(read);
  const { service } = createVectorizationFromConfig(backend);
  const sourceDirectoryPath = read.string('sourceDirectoryPath');
  const prisma = new PrismaClient();
  try {
    const result = await runIngestion(
      prisma,
      createIngestor(service, () => new PrismaClient()),
      { sourceDirectoryPath, modelKey: backend.modelKey },
      {
        inputPath: sourceDirectoryPath,
        importLabel: read.optionalString('importLabel'),
        dryRun: read.boolean('dryRun'),
      }
    );
    process.stdout.write(JSON.stringify(result.metrics, null, 2) + '\n');
  } finally {
    await prisma.$disconnect();
  }
}
