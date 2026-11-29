import { PrismaClient } from '@prisma/client';
import { resolve } from 'node:path';

import { getTargetParameterRegistry } from '../config/parameter-registry';
import { parseCliArgs } from '../ingestion/core/cli';
import { runIngestion } from '../ingestion/core/run-ingestion';
import { appleVoiceMemosIngestor } from '../ingestion/apple-voice-memos/ingester';
import { createVectorizationFromConfig } from '../ingestion/vectorization';
import {
  createIngestParameterReader,
  formatParameterHelpLine,
  readIngestVectorization,
} from './ingest-parameters';

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const target = 'apple_voice_memos_ingest';
  if (args.has('help')) {
    const options = getTargetParameterRegistry(target)
      .parameters.map(formatParameterHelpLine)
      .join('\n');
    process.stdout.write(`Usage: pnpm ingest:apple-voice-memos [options]\n${options}\n`);
    return;
  }
  const read = createIngestParameterReader(target, args);
  const { backend } = readIngestVectorization(read);
  const { service } = createVectorizationFromConfig(backend);
  const sourceDirectoryPath = resolve(read.string('sourceDirectoryPath'));
  const prisma = new PrismaClient();
  try {
    const result = await runIngestion(
      prisma,
      appleVoiceMemosIngestor(service, () => new PrismaClient()),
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
void main().catch((error: unknown) => {
  process.stderr.write(String(error) + '\n');
  process.exitCode = 1;
});
