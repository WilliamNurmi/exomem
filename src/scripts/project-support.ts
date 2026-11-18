import { PrismaClient } from '@prisma/client';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export type SetupMode = 'compose-local' | 'host-dev';

const MAX_DATABASE_NAME_LENGTH = 63;
const ENV_PATH = resolve(process.cwd(), process.env.EXOMEM_ENV_FILE?.trim() || '.env');
const LOCAL_EMBEDDINGS_HOSTNAMES = new Set([
  '0.0.0.0',
  '127.0.0.1',
  '::1',
  '[::1]',
  'host.docker.internal',
  'localhost',
]);
const TRUTHY_ENVIRONMENT_VALUES = new Set([
  '1',
  'true',
  'yes',
  'on',
]);
const DEFAULT_LOCAL_EMBEDDINGS_ENDPOINTS = new Set([
  'http://127.0.0.1:8000/v1/embeddings',
  'http://127.0.0.1:8010/v1/embeddings',
]);

// The .env parser of the dependency-free launcher (scripts/lib/bootstrap.cjs), so both read
// .env the same way. The relative path holds from src/scripts and from dist/scripts.
const { parseEnvContent } = createRequire(__filename)('../../scripts/lib/bootstrap.cjs') as {
  readonly parseEnvContent: (contents: string) => Readonly<Record<string, string>>;
};

export const readWorkspaceEnvFile = (): Readonly<Record<string, string>> =>
  existsSync(ENV_PATH) ? parseEnvContent(readFileSync(ENV_PATH, 'utf8')) : {};

export const requireEnvFile = (): void => {
  if (!existsSync(ENV_PATH)) {
    throw new Error(
      `Missing ${ENV_PATH}. Run \`pnpm project:setup\` for compose-local or \`pnpm project:setup:host-dev\` for host-dev.`,
    );
  }
};

export const resolveSetupMode = (
  environment: Readonly<Record<string, string | undefined>>,
): SetupMode => {
  const setupMode = environment.EXOMEM_SETUP_MODE?.trim();

  if (setupMode === undefined || setupMode.length === 0) {
    return 'host-dev';
  }

  if (setupMode !== 'compose-local' && setupMode !== 'host-dev') {
    throw new Error(
      'Invalid EXOMEM_SETUP_MODE in .env. Expected "compose-local" or "host-dev".',
    );
  }

  return setupMode;
};

export const resolveRequiredProcessEnv = (key: string): string => {
  const value = process.env[key]?.trim();

  if (value === undefined || value.length === 0) {
    throw new Error(`Missing required environment variable ${key}.`);
  }

  return value;
};

export const parseDatabaseName = (
  connectionString: string,
  label: string,
): string => {
  const parsed = parseConnectionString(connectionString, label);
  const databaseName = parsed.pathname.replace(/^\/+/u, '');

  if (databaseName.length === 0) {
    throw new Error(`${label} must include a database name.`);
  }

  return validateIdentifier(databaseName, `${label} database name`);
};

export const createAdminDatabaseUrl = (connectionString: string): string => {
  const parsed = parseConnectionString(connectionString, 'DATABASE_URL');
  parsed.pathname = '/postgres';
  return parsed.toString();
};

export const createComposeLocalSuperuserDatabaseUrl = (connectionString: string): string => {
  const parsed = parseConnectionString(connectionString, 'DATABASE_URL');
  parsed.username = 'postgres';
  parsed.password = 'postgres';
  parsed.pathname = '/postgres';
  return parsed.toString();
};

export const replaceDatabaseName = (
  connectionString: string,
  databaseName: string,
): string => {
  const parsed = parseConnectionString(connectionString, 'DATABASE_URL');
  parsed.pathname = `/${validateIdentifier(databaseName, 'database name')}`;
  return parsed.toString();
};

const toIdentifierPart = (value: string, label: string): string =>
  validateIdentifier(value.replace(/[^a-zA-Z0-9_]+/gu, '_'), label);

// PostgreSQL cuts identifiers at 63 bytes; shortening the base keeps the suffix, which is
// what tells disposable databases apart.
export const buildDisposableDatabaseName = (
  baseName: string,
  suffix: string,
): string => {
  const suffixPart = `_${toIdentifierPart(suffix, 'database suffix')}`;
  const basePart = toIdentifierPart(baseName, 'database base');
  const baseBudget = Math.max(1, MAX_DATABASE_NAME_LENGTH - suffixPart.length);

  return `${basePart.slice(0, baseBudget)}${suffixPart}`;
};

export const createPrismaClientForUrl = (
  databaseUrl: string,
): PrismaClient =>
  new PrismaClient({
    datasources: {
      db: {
        url: databaseUrl,
      },
    },
  });

export const assertDatabaseReachable = async (databaseUrl: string): Promise<void> => {
  const prisma = createPrismaClientForUrl(databaseUrl);

  try {
    await prisma.$queryRawUnsafe('SELECT 1');
  } finally {
    await prisma.$disconnect();
  }
};

export const currentRoleCanCreateDatabase = async (databaseUrl: string): Promise<boolean> => {
  const prisma = createPrismaClientForUrl(databaseUrl);

  try {
    const rows = await prisma.$queryRawUnsafe<readonly { canCreateDatabase: boolean }[]>(
      'SELECT COALESCE((SELECT rolcreatedb FROM pg_roles WHERE rolname = current_user), false) AS "canCreateDatabase"',
    );

    return rows[0]?.canCreateDatabase ?? false;
  } finally {
    await prisma.$disconnect();
  }
};

export const databaseExists = async (
  adminDatabaseUrl: string,
  databaseName: string,
): Promise<boolean> => {
  const prisma = createPrismaClientForUrl(adminDatabaseUrl);

  try {
    const rows = await prisma.$queryRawUnsafe<readonly { exists: boolean }[]>(
      `SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = '${validateIdentifier(databaseName, 'database name')}') AS "exists"`,
    );

    return rows[0]?.exists ?? false;
  } finally {
    await prisma.$disconnect();
  }
};

export const ensureVectorExtension = async (databaseUrl: string): Promise<void> => {
  const prisma = createPrismaClientForUrl(databaseUrl);

  try {
    await prisma.$executeRawUnsafe('CREATE EXTENSION IF NOT EXISTS vector');
  } finally {
    await prisma.$disconnect();
  }
};

export const hasVectorExtension = async (databaseUrl: string): Promise<boolean> => {
  const prisma = createPrismaClientForUrl(databaseUrl);

  try {
    const rows = await prisma.$queryRawUnsafe<readonly { extname: string }[]>(
      "SELECT extname FROM pg_extension WHERE extname = 'vector'",
    );

    return rows.length > 0;
  } finally {
    await prisma.$disconnect();
  }
};

export const createDatabase = async (
  adminDatabaseUrl: string,
  databaseName: string,
): Promise<void> => {
  const prisma = createPrismaClientForUrl(adminDatabaseUrl);

  try {
    await prisma.$executeRawUnsafe(
      `CREATE DATABASE "${validateIdentifier(databaseName, 'database name')}"`,
    );
  } finally {
    await prisma.$disconnect();
  }
};

export const dropDatabase = async (
  adminDatabaseUrl: string,
  databaseName: string,
): Promise<void> => {
  const prisma = createPrismaClientForUrl(adminDatabaseUrl);

  try {
    await prisma.$executeRawUnsafe(
      `DROP DATABASE IF EXISTS "${validateIdentifier(databaseName, 'database name')}" WITH (FORCE)`,
    );
  } finally {
    await prisma.$disconnect();
  }
};

export const resolveEmbeddingsHealthEndpoint = (
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined => {
  const composeCpuEnabled = isTruthyEnvironmentValue(environment.EXOMEM_STACK_EMBEDDINGS_CPU);
  if (composeCpuEnabled) {
    return buildHealthUrl(resolveRequiredEnvironmentValue(environment, 'EXOMEM_EMBEDDINGS_ENDPOINT'));
  }

  const externalEndpoint = environment.EXTERNAL_EMBEDDINGS_ENDPOINT?.trim();
  const localEndpoint = environment.EXOMEM_EMBEDDINGS_ENDPOINT?.trim();
  if (
    externalEndpoint !== undefined &&
    externalEndpoint.length > 0 &&
    isLocalEmbeddingsEndpoint(externalEndpoint, 'EXTERNAL_EMBEDDINGS_ENDPOINT') &&
    isCustomLocalEmbeddingsEndpoint(externalEndpoint, 'EXTERNAL_EMBEDDINGS_ENDPOINT')
  ) {
    return buildHealthUrl(externalEndpoint);
  }

  if (
    (externalEndpoint === undefined || externalEndpoint.length === 0) &&
    localEndpoint !== undefined &&
    localEndpoint.length > 0 &&
    isLocalEmbeddingsEndpoint(localEndpoint, 'EXOMEM_EMBEDDINGS_ENDPOINT') &&
    isCustomLocalEmbeddingsEndpoint(localEndpoint, 'EXOMEM_EMBEDDINGS_ENDPOINT')
  ) {
    return buildHealthUrl(localEndpoint);
  }

  return undefined;
};

const buildHealthUrl = (endpoint: string): string => {
  const parsed = parseConnectionString(endpoint, 'EXOMEM_EMBEDDINGS_ENDPOINT');
  parsed.pathname = '/healthz';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
};

const isLocalEmbeddingsEndpoint = (endpoint: string, label: string): boolean =>
  LOCAL_EMBEDDINGS_HOSTNAMES.has(
    parseConnectionString(endpoint, label).hostname.toLowerCase(),
  );

const isCustomLocalEmbeddingsEndpoint = (endpoint: string, label: string): boolean =>
  !DEFAULT_LOCAL_EMBEDDINGS_ENDPOINTS.has(
    parseConnectionString(endpoint, label).toString(),
  );

const isTruthyEnvironmentValue = (value: string | undefined): boolean => {
  const trimmed = value?.trim().toLowerCase();

  return trimmed !== undefined && TRUTHY_ENVIRONMENT_VALUES.has(trimmed);
};

const parseConnectionString = (value: string, label: string): URL => {
  try {
    return new URL(value);
  } catch {
    throw new Error(`${label} must be a valid URL.`);
  }
};

const resolveRequiredEnvironmentValue = (
  environment: Readonly<Record<string, string | undefined>>,
  key: string,
): string => {
  const value = environment[key]?.trim();

  if (value === undefined || value.length === 0) {
    throw new Error(`Missing required environment variable ${key}.`);
  }

  return value;
};

const validateIdentifier = (
  value: string,
  label: string,
): string => {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/u.test(value)) {
    throw new Error(`Invalid ${label}: ${value}`);
  }

  return value;
};
