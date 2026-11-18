import { PrismaClient } from '@prisma/client';

import { parseCliArgs, readBooleanArg, readStringArg } from '../ingestion/core/cli';
import { createExomemQueryServices } from '../query';

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    process.stdout.write(`Usage: pnpm ts:run src/scripts/eval-exomem-expand.ts --record-id=<uuid> [--json=true]\n`);
    return;
  }

  const recordId = readStringArg(args, 'record-id');

  if (recordId === undefined || recordId.trim().length === 0) {
    throw new Error('Missing required --record-id=<uuid>.');
  }

  const prisma = new PrismaClient();

  try {
    const services = createExomemQueryServices({
      prisma,
      serverVersion: '0.1.0',
    });
    const response = await services.expand({
      ref: {
        id: recordId,
      },
      include: {
        edgeMetadata: true,
      },
    });

    process.stdout.write(
      readBooleanArg(args, 'json')
        ? `${JSON.stringify(response, null, 2)}\n`
        : `${JSON.stringify(response, null, 2)}\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
};

void main();
