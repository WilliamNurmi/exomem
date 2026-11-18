import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PrismaClient } from '@prisma/client';

import {
  assertDemoDatabaseUrl,
  resolveDemoCorpusPaths,
  stageDemoAppleMessagesDatabase,
  stageDemoMessengerArchive,
} from '../demo/corpus';
import { buildDemoIngestPlan, DemoIngestStep } from '../demo/seed-plan';
import { parseCliArgs, readBooleanArg } from '../ingestion/core/cli';

import {
  createAdminDatabaseUrl,
  createDatabase,
  databaseExists,
  ensureVectorExtension,
  resolveRequiredProcessEnv,
} from './project-support';

const HELP_TEXT = `Seed the synthetic demo workspace (Messenger, WhatsApp, Telegram and Apple Messages chats, Obsidian, Notion and Apple Notes notes, and voice-memo transcripts from src/demo/corpus).

Usage:
  pnpm demo:init                                # once: writes .env.demo from .env (demo database, port, token)
  EXOMEM_ENV_FILE=.env.demo pnpm demo:seed [options]

Options:
  --deterministic-embeddings   Hash-based embeddings instead of the configured embedding service (offline smoke runs only; search quality is meaningless).
  --help                       Show this help text.

The target DATABASE_URL must name a database containing "demo". The database is created and migrated when missing.
Re-running is safe: the ingesters converge on the same records.
`;

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    process.stdout.write(HELP_TEXT);

    return;
  }

  const databaseUrl = resolveRequiredProcessEnv('DATABASE_URL');
  const databaseName = assertDemoDatabaseUrl(databaseUrl);

  await prepareDemoDatabase(databaseUrl, databaseName);

  const paths = resolveDemoCorpusPaths();
  const stagingDirectory = await mkdtemp(join(tmpdir(), 'exomem-demo-seed-'));

  try {
    const messengerArchive = await stageDemoMessengerArchive(paths, stagingDirectory);
    const plan = buildDemoIngestPlan({
      paths,
      messengerArchive,
      appleMessagesDatabasePath: await stageDemoAppleMessagesDatabase(paths, stagingDirectory),
      notionStagingDirectory: join(stagingDirectory, 'notion-vault'),
      deterministicEmbeddings: readBooleanArg(args, 'deterministic-embeddings'),
    });

    plan.forEach(runIngestStep);
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }

  await printDemoSummary(databaseUrl, databaseName);
};

const prepareDemoDatabase = async (databaseUrl: string, databaseName: string): Promise<void> => {
  const adminDatabaseUrl = createAdminDatabaseUrl(databaseUrl);

  if (!(await databaseExists(adminDatabaseUrl, databaseName))) {
    writeProgress(`Creating database ${databaseName}...`);
    await createDatabase(adminDatabaseUrl, databaseName);
  }

  await ensureVectorExtension(databaseUrl);
  runPackageScript('db:migrate:deploy', []);
};

const runIngestStep = (step: DemoIngestStep): void => {
  writeProgress(`pnpm ${step.packageScript}`);
  runPackageScript(step.packageScript, step.args);
};

const runPackageScript = (packageScript: string, args: readonly string[]): void => {
  const result = spawnSync('corepack', ['pnpm', packageScript, ...args], {
    stdio: 'inherit',
    env: process.env,
    shell: false,
  });

  if (result.error !== undefined) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`pnpm ${packageScript} failed with exit code ${String(result.status)}.`);
  }
};

const printDemoSummary = async (databaseUrl: string, databaseName: string): Promise<void> => {
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

  try {
    const rows = await prisma.$queryRaw<readonly { key: string; record_count: bigint }[]>`
      SELECT s.key, COUNT(r.id) AS record_count
      FROM active_sources s
      LEFT JOIN active_records r ON r.source_id = s.id
      GROUP BY s.key
      ORDER BY s.key
    `;

    writeProgress(`Demo workspace ready in ${databaseName}:`);
    rows.forEach((row) => {
      writeProgress(`  ${row.key}: ${row.record_count.toString()} records`);
    });
  } finally {
    await prisma.$disconnect();
  }
};

const writeProgress = (message: string): void => {
  process.stderr.write(`[demo:seed] ${message}\n`);
};

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
