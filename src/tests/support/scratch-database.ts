import { PrismaClient } from '@prisma/client';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';

const executeFile = promisify(execFile);

export const SCRATCH_DATABASE_NAME_PREFIX = 'exomem_test_';

export type ScratchProvisionResult =
  | { readonly kind: 'ready' }
  | { readonly kind: 'skip'; readonly reason: string };

export interface ScratchDatabaseContext {
  readonly databaseName: string;
  readonly createClient: () => PrismaClient;
  readonly provision: () => Promise<ScratchProvisionResult>;
  readonly provisionOrThrow: () => Promise<void>;
  readonly drop: () => Promise<void>;
}

export const createScratchDatabaseContext = (
  databaseName: string,
): ScratchDatabaseContext => {
  if (!databaseName.startsWith(SCRATCH_DATABASE_NAME_PREFIX)) {
    throw new Error(
      `Scratch database name "${databaseName}" must start with "${SCRATCH_DATABASE_NAME_PREFIX}".`,
    );
  }

  const adminDatabaseUrl = readConfiguredDatabaseUrl();
  const scratchDatabaseUrl =
    adminDatabaseUrl === null
      ? null
      : buildScratchDatabaseUrl(adminDatabaseUrl, databaseName);

  const createClient = (): PrismaClient => {
    if (scratchDatabaseUrl === null) {
      throw new Error(
        'DATABASE_URL is not configured; cannot create a scratch database client.',
      );
    }

    return new PrismaClient({
      datasources: {
        db: {
          url: scratchDatabaseUrl,
        },
      },
    });
  };

  const drop = async (): Promise<void> => {
    if (adminDatabaseUrl === null) {
      return;
    }

    await withAdminClient(adminDatabaseUrl, async (adminPrisma) => {
      try {
        await adminPrisma.$executeRawUnsafe(
          `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
        );
      } catch {
        // Best-effort cleanup; a leftover scratch database is recreated next run.
      }
    });
  };

  const provision = async (): Promise<ScratchProvisionResult> => {
    if (adminDatabaseUrl === null || scratchDatabaseUrl === null) {
      return {
        kind: 'skip',
        reason: 'DATABASE_URL is not configured',
      };
    }

    const created = await withAdminClient(adminDatabaseUrl, (adminPrisma) =>
      recreateScratchDatabase(adminPrisma, databaseName),
    );

    if (!created) {
      return {
        kind: 'skip',
        reason: `scratch database "${databaseName}" could not be created (missing CREATEDB privilege?)`,
      };
    }

    const scratchPrisma = createClient();
    const vectorExtensionReady = await ensureVectorExtension(
      scratchPrisma,
      databaseName,
    );

    await scratchPrisma.$disconnect();

    if (!vectorExtensionReady) {
      await drop();

      return {
        kind: 'skip',
        reason: `vector extension could not be provisioned on scratch database "${databaseName}"`,
      };
    }

    await applyMigrations(scratchDatabaseUrl);

    return {
      kind: 'ready',
    };
  };

  const provisionOrThrow = async (): Promise<void> => {
    const result = await provision();

    if (result.kind === 'skip') {
      throw new Error(
        `Scratch database "${databaseName}" is unavailable: ${result.reason}`,
      );
    }
  };

  return {
    databaseName,
    createClient,
    provision,
    provisionOrThrow,
    drop,
  };
};

export const assertScratchDatabase = async (
  prisma: PrismaClient,
): Promise<void> => {
  const rows = await prisma.$queryRaw<
    ReadonlyArray<{ readonly name: string }>
  >`SELECT current_database() AS name`;
  const connectedDatabaseName: string | undefined =
    rows.length > 0 ? rows[0].name : undefined;

  if (
    connectedDatabaseName === undefined ||
    !connectedDatabaseName.startsWith(SCRATCH_DATABASE_NAME_PREFIX)
  ) {
    throw new Error(
      `Refusing to write test fixtures into database "${connectedDatabaseName ?? 'unknown'}": ` +
        `fixture writers must target a scratch database whose name starts with "${SCRATCH_DATABASE_NAME_PREFIX}". ` +
        'Provision one via createScratchDatabaseContext() from src/tests/support/scratch-database.',
    );
  }
};

const readConfiguredDatabaseUrl = (): string | null => {
  const configured = process.env.DATABASE_URL;

  if (configured === undefined || configured.trim().length === 0) {
    return null;
  }

  return configured;
};

const buildScratchDatabaseUrl = (
  adminDatabaseUrl: string,
  databaseName: string,
): string => {
  const url = new URL(adminDatabaseUrl);

  url.pathname = `/${databaseName}`;

  return url.toString();
};

const withAdminClient = async <T>(
  adminDatabaseUrl: string,
  operation: (adminPrisma: PrismaClient) => Promise<T>,
): Promise<T> => {
  const adminPrisma = new PrismaClient({
    datasources: {
      db: {
        url: adminDatabaseUrl,
      },
    },
  });

  try {
    return await operation(adminPrisma);
  } finally {
    await adminPrisma.$disconnect();
  }
};

const recreateScratchDatabase = async (
  adminPrisma: PrismaClient,
  databaseName: string,
): Promise<boolean> => {
  try {
    await adminPrisma.$executeRawUnsafe(
      `DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`,
    );
    await adminPrisma.$executeRawUnsafe(`CREATE DATABASE "${databaseName}"`);

    return true;
  } catch {
    return false;
  }
};

const ensureVectorExtension = async (
  scratchPrisma: PrismaClient,
  databaseName: string,
): Promise<boolean> => {
  try {
    await scratchPrisma.$executeRawUnsafe('CREATE EXTENSION IF NOT EXISTS vector');

    return true;
  } catch {
    // Mirror scripts/setup-db.sh: on host-dev the OS user is the Postgres
    // superuser, reachable over the local socket without a URL.
    try {
      await executeFile('psql', [
        '-v',
        'ON_ERROR_STOP=1',
        '-d',
        databaseName,
        '-c',
        'CREATE EXTENSION IF NOT EXISTS vector;',
      ]);

      return true;
    } catch {
      return false;
    }
  }
};

const applyMigrations = async (scratchDatabaseUrl: string): Promise<void> => {
  const prismaBinary = resolve(process.cwd(), 'node_modules', '.bin', 'prisma');

  // Real environment variables take precedence over .env for the Prisma CLI,
  // so overriding here safely retargets migrate deploy at the scratch DB.
  await executeFile(prismaBinary, ['migrate', 'deploy'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      DATABASE_URL: scratchDatabaseUrl,
      SHADOW_DATABASE_URL: scratchDatabaseUrl,
    },
  });
};
