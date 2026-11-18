import { PrismaClient } from '@prisma/client';

import { parseCliArgs } from '../ingestion/core/cli';

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    printHelp();

    return;
  }

  const includeMigrations = args.has('include-migrations');
  const prisma = new PrismaClient();

  try {
    const currentDatabase = await readCurrentDatabase(prisma);
    process.stdout.write(
      `Preparing wipe for database "${currentDatabase}" (includeMigrations=${includeMigrations})...\n`,
    );

    const tableNames = await readWipeTargetTableNames(prisma, includeMigrations);

    if (tableNames.length === 0) {
      process.stdout.write('No wipe target tables found. Nothing to do.\n');

      return;
    }

    process.stdout.write(
      `Wiping ${tableNames.length} public table(s): ${tableNames.join(', ')}\n`,
    );

    const truncateTargetTables = tableNames
      .map((tableName) => `"public"."${escapeIdentifier(tableName)}"`)
      .join(', ');

    await prisma.$executeRawUnsafe(
      `TRUNCATE TABLE ${truncateTargetTables} RESTART IDENTITY CASCADE`,
    );

    process.stdout.write('Database wipe completed.\n');
  } finally {
    await prisma.$disconnect();
  }
};

const readCurrentDatabase = async (
  prisma: PrismaClient,
): Promise<string> => {
  const rows = await prisma.$queryRawUnsafe<
    readonly {
      readonly current_database: string;
    }[]
  >('SELECT current_database() AS current_database');

  if (rows.length === 0) {
    throw new Error('Failed to determine current database name.');
  }

  return rows[0].current_database;
};

const readWipeTargetTableNames = async (
  prisma: PrismaClient,
  includeMigrations: boolean,
): Promise<readonly string[]> => {
  const rows = await prisma.$queryRawUnsafe<
    readonly {
      readonly tablename: string;
    }[]
  >(
    `
      SELECT tablename
      FROM pg_tables
      WHERE schemaname = 'public'
      ${includeMigrations ? '' : "AND tablename <> '_prisma_migrations'"}
      ORDER BY tablename ASC
    `,
  );

  return rows.map((row) => row.tablename);
};

const printHelp = (): void => {
  process.stdout.write(`
Usage:
  pnpm db:wipe [--include-migrations]

Behavior:
  - Truncates all tables in schema public with RESTART IDENTITY CASCADE
  - By default keeps _prisma_migrations untouched

Options:
  --include-migrations  Also truncate _prisma_migrations
  --help                Show this help text
`);
};

const escapeIdentifier = (value: string): string =>
  value.replace(/"/gu, '""');

void main();
