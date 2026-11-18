import { PrismaClient } from '@prisma/client';

import { parseCliArgs, readBooleanArg } from '../ingestion/core/cli';

const ROAM_SOURCE_KEY = 'roam_research';

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    printHelp();

    return;
  }

  const dryRun = readBooleanArg(args, 'dry-run');
  const prisma = new PrismaClient();

  try {
    const source = await prisma.source.findUnique({
      where: {
        key: ROAM_SOURCE_KEY,
      },
      select: {
        id: true,
      },
    });

    if (source === null) {
      process.stdout.write(
        `No source row found for key "${ROAM_SOURCE_KEY}". Nothing to clean.\n`,
      );

      return;
    }

    const counts = await countRoamRows(prisma, source.id);

    if (dryRun) {
      process.stdout.write(
        `Roam cleanup dry-run for source "${ROAM_SOURCE_KEY}":\n${JSON.stringify(counts, null, 2)}\n`,
      );

      return;
    }

    await prisma.$transaction([
      prisma.record.deleteMany({
        where: {
          sourceId: source.id,
        },
      }),
      prisma.collection.deleteMany({
        where: {
          sourceId: source.id,
        },
      }),
      prisma.personIdentity.deleteMany({
        where: {
          sourceId: source.id,
        },
      }),
      prisma.mediaAsset.deleteMany({
        where: {
          sourceId: source.id,
        },
      }),
      prisma.importBatch.deleteMany({
        where: {
          sourceId: source.id,
        },
      }),
    ]);

    process.stdout.write(
      `Roam cleanup completed for source "${ROAM_SOURCE_KEY}". Removed rows:\n${JSON.stringify(
        counts,
        null,
        2,
      )}\n`,
    );
  } catch (error) {
    process.stderr.write(`${errorToString(error)}\n`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
};

const countRoamRows = async (
  prisma: PrismaClient,
  sourceId: string,
): Promise<Record<string, number>> => {
  const [records, collections, personIdentities, mediaAssets, importBatches] =
    await Promise.all([
      prisma.record.count({
        where: {
          sourceId,
        },
      }),
      prisma.collection.count({
        where: {
          sourceId,
        },
      }),
      prisma.personIdentity.count({
        where: {
          sourceId,
        },
      }),
      prisma.mediaAsset.count({
        where: {
          sourceId,
        },
      }),
      prisma.importBatch.count({
        where: {
          sourceId,
        },
      }),
    ]);

  return {
    records,
    collections,
    person_identities: personIdentities,
    media_assets: mediaAssets,
    import_batches: importBatches,
  };
};

const printHelp = (): void => {
  process.stdout.write(`
Usage:
  pnpm exec ts-node src/scripts/db-cleanup-roam.ts [--dry-run]

Options:
  --dry-run[=true|false]    Show affected row counts without deleting
  --help                    Show this help text
`);
};

const errorToString = (error: unknown): string => {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  return String(error);
};

void main();
