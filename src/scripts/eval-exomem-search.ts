import { PrismaClient } from '@prisma/client';

import { parseCliArgs, readBooleanArg, readNumberArg, readStringArg } from '../ingestion/core/cli';
import { normalizeQueryInstruction } from '../ingestion/vectorization';
import { createExomemQueryServices } from '../query';

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    process.stdout.write(`Usage: pnpm ts:run src/scripts/eval-exomem-search.ts --query=<text> [--query-instruction=<text>] [--top-k=<n>] [--filter-json=<json>] [--json=true]\n`);
    return;
  }

  const query = readStringArg(args, 'query');

  if (query === undefined || query.trim().length === 0) {
    throw new Error('Missing required --query=<text>.');
  }

  const filterJson = readStringArg(args, 'filter-json');
  const prisma = new PrismaClient();

  try {
    const services = createExomemQueryServices({
      prisma,
      serverVersion: '0.1.0',
    });
    const response = await services.search({
      query,
      queryInstruction: normalizeQueryInstruction(
        readStringArg(args, 'query-instruction'),
      ),
      topK: readNumberArg(args, 'top-k') ?? 10,
      textView: (readStringArg(args, 'text-view') as 'canonical' | 'rendered' | undefined) ??
        'rendered',
      includeInternals: readBooleanArg(args, 'include-internals'),
      includeFacets: readBooleanArg(args, 'include-facets'),
      filter:
        filterJson === undefined
          ? undefined
          : (JSON.parse(filterJson) as {
              readonly [key: string]: unknown;
            }),
    });

    const outputJson = readBooleanArg(args, 'json');

    if (outputJson) {
      process.stdout.write(`${JSON.stringify(response, null, 2)}\n`);
      return;
    }

    process.stdout.write(
      response.hits
        .map(
          (hit, index) =>
            [
              `#${index + 1} ${hit.record.recordTypeKey} ${hit.record.id}`,
              `score=${hit.score?.semantic?.toFixed(4) ?? 'n/a'} source=${hit.record.sourceKey} occurredAt=${hit.record.occurredAt ?? '(missing)'}`,
              ...(hit.passages.length === 0
                ? ['(no passages)']
                : hit.passages.map((passage) =>
                    `${passage.passageRef} | rank=${passage.anchorRank ?? 'n/a'} | ${passage.text}`,
                  )),
            ].join('\n'),
        )
        .join('\n\n') + '\n',
    );
  } finally {
    await prisma.$disconnect();
  }
};

void main();
