import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  assertDatabaseReachable,
  createAdminDatabaseUrl,
  databaseExists,
  hasVectorExtension,
  parseDatabaseName,
  readWorkspaceEnvFile,
  requireEnvFile,
  resolveEmbeddingsHealthEndpoint,
  resolveRequiredProcessEnv,
  resolveSetupMode,
} from './project-support';
import { detectSourcePresence } from '../sources/presence';
import { listImportableSources } from '../sources/registry';

const main = async (): Promise<void> => {
  requireEnvFile();

  const envFile = readWorkspaceEnvFile();
  const setupMode = resolveSetupMode(envFile);

  printOk(`.env present with EXOMEM_SETUP_MODE=${setupMode}`);

  if (process.platform !== 'win32') {
    for (const utility of ['zip', 'unzip']) {
      const probe = spawnSync(utility, ['-v'], { stdio: 'ignore' });
      if (probe.status !== 0) {
        throw new Error(`Install ${utility} in the archive runtime for ZIP imports and project:smoke.`);
      }
    }
    printOk('zip and unzip available in the archive runtime');
  }

  const dataDirectory = resolve(process.cwd(), resolveRequiredProcessEnv('DATA_DIR'));
  if (!existsSync(dataDirectory)) {
    throw new Error(`DATA_DIR does not exist: ${dataDirectory}`);
  }
  printOk(`DATA_DIR exists at ${dataDirectory}`);

  const primaryDatabaseUrl = resolveRequiredProcessEnv('DATABASE_URL');
  const shadowDatabaseUrl = resolveRequiredProcessEnv('SHADOW_DATABASE_URL');
  const adminDatabaseUrl = createAdminDatabaseUrl(primaryDatabaseUrl);
  const primaryDatabaseName = parseDatabaseName(primaryDatabaseUrl, 'DATABASE_URL');
  const shadowDatabaseName = parseDatabaseName(shadowDatabaseUrl, 'SHADOW_DATABASE_URL');

  await assertDatabaseReachable(primaryDatabaseUrl);
  printOk(`Primary database reachable (${primaryDatabaseName})`);

  await assertDatabaseReachable(shadowDatabaseUrl);
  printOk(`Shadow database reachable (${shadowDatabaseName})`);

  if (!(await databaseExists(adminDatabaseUrl, primaryDatabaseName))) {
    throw new Error(`Primary database does not exist: ${primaryDatabaseName}`);
  }
  printOk(`Primary database exists (${primaryDatabaseName})`);

  if (!(await databaseExists(adminDatabaseUrl, shadowDatabaseName))) {
    throw new Error(`Shadow database does not exist: ${shadowDatabaseName}`);
  }
  printOk(`Shadow database exists (${shadowDatabaseName})`);

  if (!(await hasVectorExtension(primaryDatabaseUrl))) {
    throw new Error(`Primary database is missing the vector extension: ${primaryDatabaseName}`);
  }
  printOk(`Primary database has vector enabled (${primaryDatabaseName})`);

  if (!(await hasVectorExtension(shadowDatabaseUrl))) {
    throw new Error(`Shadow database is missing the vector extension: ${shadowDatabaseName}`);
  }
  printOk(`Shadow database has vector enabled (${shadowDatabaseName})`);

  runPrismaMigrateStatus();
  printOk('Prisma migration status is healthy');

  const embeddingsHealthEndpoint = resolveEmbeddingsHealthEndpoint({
    ...envFile,
    ...process.env,
  });
  if (embeddingsHealthEndpoint !== undefined) {
    await assertHttpHealth(embeddingsHealthEndpoint);
    printOk(`Embeddings endpoint reachable (${embeddingsHealthEndpoint})`);
  } else {
    process.stdout.write('[skip] Embeddings health check not requested by current configuration.\n');
  }

  reportMcpToken({
    ...envFile,
    ...process.env,
  });
  reportSourceExports(dataDirectory);
};

// Informational: the doctor never fails on missing exports or the HTTP token.
const reportMcpToken = (environment: Readonly<Record<string, string | undefined>>): void => {
  const token = environment.EXOMEM_MCP_TOKEN ?? '';

  process.stdout.write(
    token.length >= 32
      ? '[ok] EXOMEM_MCP_TOKEN set for pnpm mcp:http\n'
      : '[info] EXOMEM_MCP_TOKEN missing: run `pnpm mcp:token` before `pnpm mcp:http` or `pnpm link:start`\n',
  );
};

const reportSourceExports = (dataDirectory: string): void => {
  const presentKeys = listImportableSources()
    .map((definition) => ({
      definition,
      presence: detectSourcePresence(definition, {
        dataDirectory,
        environment: process.env,
        repositoryRoot: resolve(__dirname, '../..'),
      }),
    }))
    .filter((entry) => entry.presence.present)
    .map((entry) => `${entry.definition.key} (${entry.presence.matchedFileCount} file(s))`);

  process.stdout.write(
    presentKeys.length === 0
      ? '[info] No source exports found yet; `pnpm sources:status` lists sources and where their exports go\n'
      : `[ok] Source exports present: ${presentKeys.join(', ')} — \`pnpm sources:status\` shows ingested counts\n`,
  );
};

const runPrismaMigrateStatus = (): void => {
  const result = spawnSync(
    process.execPath,
    [resolve(process.cwd(), 'dx'), 'prisma', 'migrate', 'status'],
    {
      cwd: process.cwd(),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      shell: false,
    },
  );

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    const output = (result.stderr || result.stdout || '').trim();
    throw new Error(`prisma migrate status failed: ${output}`);
  }
};

const assertHttpHealth = async (healthUrl: string): Promise<void> => {
  const response = await fetch(healthUrl, {
    method: 'GET',
  });

  if (!response.ok) {
    throw new Error(`Embeddings health check failed for ${healthUrl}: ${response.status} ${response.statusText}`);
  }
};

const printOk = (message: string): void => {
  process.stdout.write(`[ok] ${message}\n`);
};

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
