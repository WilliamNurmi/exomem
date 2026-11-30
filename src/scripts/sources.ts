import { PrismaClient } from '@prisma/client';
import { writeFileSync } from 'fs';
import { resolve } from 'path';

import { activeRecordWhere, activeSourceWhere } from '../query/soft-delete';
import { detectSourcePresence, SourcePresence } from '../sources/presence';
import { getSourceDefinition, SOURCE_REGISTRY, SourceDefinition } from '../sources/registry';
import { renderPlaybookSection, renderSourcesDocument } from '../sources/render';

const REPOSITORY_ROOT = resolve(__dirname, '../..');
const SOURCES_DOC_PATH = resolve(REPOSITORY_ROOT, 'docs/sources.md');
const USAGE = [
  'Usage:',
  '  pnpm sources:status [--json]   registry sources, exports present on disk, records ingested',
  '  pnpm sources:guide <key>       export playbook for one source',
  '  pnpm sources:docs              regenerate docs/sources.md',
].join('\n');

interface SourceStatusRow {
  readonly key: string;
  readonly displayName: string;
  readonly status: SourceDefinition['status'];
  readonly exportPresent: boolean;
  readonly exportLocation: string;
  readonly exportFileCount: number;
  readonly ingestedRecordCount: number | null;
  readonly ingestCommand: string | null;
  readonly requirements: string | null;
  readonly docs: readonly string[];
}

const main = async (): Promise<void> => {
  const [command, ...rest] = process.argv.slice(2);

  if (command === 'status') {
    await printStatus(rest.includes('--json'));
    return;
  }

  if (command === 'guide') {
    printGuide(rest[0]);
    return;
  }

  if (command === 'docs') {
    writeFileSync(SOURCES_DOC_PATH, `${renderSourcesDocument()}\n`, 'utf8');
    process.stdout.write(`Wrote ${SOURCES_DOC_PATH}\n`);
    return;
  }

  throw new Error(USAGE);
};

const printStatus = async (asJson: boolean): Promise<void> => {
  const ingestedCounts = await readIngestedRecordCounts();
  const rows = SOURCE_REGISTRY.map((definition): SourceStatusRow => {
    const presence: SourcePresence = detectSourcePresence(definition, {
      dataDirectory: process.env.DATA_DIR ?? './data',
      environment: process.env,
      repositoryRoot: REPOSITORY_ROOT,
    });

    return {
      key: definition.key,
      displayName: definition.displayName,
      status: definition.status,
      exportPresent: presence.present,
      exportLocation: presence.location,
      exportFileCount: presence.matchedFileCount,
      ingestedRecordCount:
        ingestedCounts === undefined ? null : (ingestedCounts.get(definition.key) ?? 0),
      ingestCommand: definition.ingest?.command ?? null,
      requirements: definition.ingest?.requirements ?? null,
      docs: definition.docs,
    };
  });

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ sources: rows, databaseReachable: ingestedCounts !== undefined }, null, 2)}\n`);
    return;
  }

  process.stdout.write(
    [
      ingestedCounts === undefined ? '[warn] database unreachable: ingested counts unknown' : undefined,
      ...rows.map(formatStatusLine),
    ]
      .filter((line) => line !== undefined)
      .join('\n') + '\n',
  );
};

const formatStatusLine = (row: SourceStatusRow): string =>
  [
    row.exportPresent ? '[export]' : '[ -    ]',
    row.ingestedRecordCount === null ? '[?]' : row.ingestedRecordCount > 0 ? `[${row.ingestedRecordCount} records]` : '[not ingested]',
    `${row.key} (${row.displayName}, ${row.status})`,
    row.exportPresent ? `— ${row.exportFileCount} file(s) in ${row.exportLocation}` : `— exports go to ${row.exportLocation}`,
    row.ingestCommand === null ? '' : `— ${row.ingestCommand}`,
  ]
    .filter((part) => part.length > 0)
    .join(' ');

const printGuide = (key: string | undefined): void => {
  if (key === undefined) {
    throw new Error(USAGE);
  }

  const definition = getSourceDefinition(key);

  process.stdout.write(
    [
      ...renderPlaybookSection(definition),
      `Docs: ${definition.docs.join(', ')}`,
      '',
    ].join('\n'),
  );
};

const readIngestedRecordCounts = async (): Promise<ReadonlyMap<string, number> | undefined> => {
  const prisma = new PrismaClient();

  try {
    const sources = await prisma.source.findMany({
      where: activeSourceWhere(),
      select: {
        key: true,
        _count: {
          select: {
            records: {
              where: { ...activeRecordWhere(), currentVersionId: { not: null } },
            },
          },
        },
      },
    });

    return new Map(sources.map((source) => [source.key, source._count.records]));
  } catch {
    return undefined;
  } finally {
    await prisma.$disconnect();
  }
};

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
