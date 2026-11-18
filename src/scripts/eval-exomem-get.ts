import { PrismaClient } from '@prisma/client';

import { parseCliArgs, readBooleanArg, readStringArg } from '../ingestion/core/cli';
import { createExomemQueryServices } from '../query';

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    process.stdout.write(`Usage: pnpm ts:run src/scripts/eval-exomem-get.ts (--record-id=<uuid>|--passage-ref=<token>|--text-chunk-id=<uuid>) [--json=true]\n`);
    return;
  }

  const recordId = readStringArg(args, 'record-id');
  const passageRef = readStringArg(args, 'passage-ref');
  const textChunkId = readStringArg(args, 'text-chunk-id');

  if (recordId === undefined && passageRef === undefined && textChunkId === undefined) {
    throw new Error('Provide --record-id=<uuid>, --passage-ref=<token>, or --text-chunk-id=<uuid>.');
  }

  const prisma = new PrismaClient();

  try {
    const services = createExomemQueryServices({
      prisma,
      serverVersion: '0.1.0',
    });
    const response = await services.get({
      target:
        textChunkId !== undefined
          ? {
              textChunkId,
            }
          : passageRef !== undefined
            ? {
                passageRef,
              }
          : {
              ref: {
                id: recordId as string,
              },
            },
      textView: (readStringArg(args, 'text-view') as 'canonical' | 'rendered' | 'agent' | undefined) ??
        'agent',
      format: readBooleanArg(args, 'json') ? 'json' : 'markdown',
      includeInternals: textChunkId !== undefined,
      include: {
        participants: true,
      },
    });

    if (readBooleanArg(args, 'json')) {
      process.stdout.write(`${JSON.stringify(response, null, 2)}\n`);
      return;
    }

    process.stdout.write(`${response.text ?? '(no text)'}\n`);
  } finally {
    await prisma.$disconnect();
  }
};

void main();
