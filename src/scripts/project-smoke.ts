import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';

import {
  buildDisposableDatabaseName,
  createAdminDatabaseUrl,
  createDatabase,
  createComposeLocalSuperuserDatabaseUrl,
  currentRoleCanCreateDatabase,
  dropDatabase,
  ensureVectorExtension,
  parseDatabaseName,
  readWorkspaceEnvFile,
  replaceDatabaseName,
  requireEnvFile,
  resolveRequiredProcessEnv,
  resolveSetupMode,
} from './project-support';

export const SMOKE_SCRIPT_SEQUENCE = [
  'db:migrate:deploy',
  'query:fixture:smoke',
] as const;

export const resolveDisposableDatabasePrivilegeAction = (input: {
  readonly setupMode: 'compose-local' | 'host-dev';
  readonly canCreateDatabase: boolean;
}): 'ready' | 'repair-host-dev-role' | 'reject-compose-local' => {
  if (input.canCreateDatabase) {
    return 'ready';
  }

  return input.setupMode === 'host-dev'
    ? 'repair-host-dev-role'
    : 'reject-compose-local';
};

const main = async (): Promise<void> => {
  if (process.platform === 'win32') {
    process.stdout.write('Skipping project smoke on Windows. Use `pnpm project:doctor` there.\n');
    return;
  }

  requireEnvFile();

  const setupMode = resolveSetupMode(readWorkspaceEnvFile());
  const primaryDatabaseUrl = resolveRequiredProcessEnv('DATABASE_URL');
  const shadowDatabaseUrl = resolveRequiredProcessEnv('SHADOW_DATABASE_URL');
  const primaryDatabaseName = parseDatabaseName(primaryDatabaseUrl, 'DATABASE_URL');
  const shadowDatabaseName = parseDatabaseName(shadowDatabaseUrl, 'SHADOW_DATABASE_URL');
  const smokeSuffix = `smoke_${randomUUID().replace(/-/gu, '').slice(0, 12)}`;
  const smokePrimaryDatabaseName = buildDisposableDatabaseName(primaryDatabaseName, smokeSuffix);
  const smokeShadowDatabaseName = buildDisposableDatabaseName(shadowDatabaseName, smokeSuffix);
  const smokePrimaryDatabaseUrl = replaceDatabaseName(primaryDatabaseUrl, smokePrimaryDatabaseName);
  const smokeShadowDatabaseUrl = replaceDatabaseName(shadowDatabaseUrl, smokeShadowDatabaseName);
  const adminDatabaseUrl = createAdminDatabaseUrl(primaryDatabaseUrl);
  const composeLocalSuperuserDatabaseUrl = setupMode === 'compose-local'
    ? createComposeLocalSuperuserDatabaseUrl(primaryDatabaseUrl)
    : undefined;

  await ensureDisposableDatabasePrivileges({
    adminDatabaseUrl,
    setupMode,
  });

  process.stdout.write(`Using disposable smoke databases ${smokePrimaryDatabaseName} and ${smokeShadowDatabaseName}.\n`);

  try {
    await dropDatabase(adminDatabaseUrl, smokePrimaryDatabaseName);
    await dropDatabase(adminDatabaseUrl, smokeShadowDatabaseName);
    await createDatabase(adminDatabaseUrl, smokePrimaryDatabaseName);
    await createDatabase(adminDatabaseUrl, smokeShadowDatabaseName);
    await ensureSmokeDatabaseVectorExtension({
      setupMode,
      smokePrimaryDatabaseUrl,
      smokeShadowDatabaseUrl,
      composeLocalSuperuserDatabaseUrl,
    });

    runSmokeScripts({
      DATABASE_URL: smokePrimaryDatabaseUrl,
      SHADOW_DATABASE_URL: smokeShadowDatabaseUrl,
    });
  } finally {
    await dropDatabase(adminDatabaseUrl, smokePrimaryDatabaseName);
    await dropDatabase(adminDatabaseUrl, smokeShadowDatabaseName);
  }
};

export const resolveSmokeVectorExtensionBootstrapAction = (input: {
  readonly setupMode: 'compose-local' | 'host-dev';
  readonly smokePrimaryDatabaseUrl: string;
  readonly smokeShadowDatabaseUrl: string;
  readonly composeLocalSuperuserDatabaseUrl: string | undefined;
}):
  | {
    readonly type: 'compose-local-superuser';
    readonly databaseUrls: readonly [string, string];
  }
  | {
    readonly type: 'host-dev-setup-db';
    readonly envOverrides: Readonly<Record<string, string>>;
  } => {
  if (input.setupMode === 'compose-local') {
    if (input.composeLocalSuperuserDatabaseUrl === undefined) {
      throw new Error('Missing compose-local superuser database URL for smoke database bootstrap.');
    }

    return {
      type: 'compose-local-superuser',
      databaseUrls: [
        replaceDatabaseName(
          input.composeLocalSuperuserDatabaseUrl,
          parseDatabaseName(input.smokePrimaryDatabaseUrl, 'DATABASE_URL'),
        ),
        replaceDatabaseName(
          input.composeLocalSuperuserDatabaseUrl,
          parseDatabaseName(input.smokeShadowDatabaseUrl, 'SHADOW_DATABASE_URL'),
        ),
      ],
    };
  }

  return {
    type: 'host-dev-setup-db',
    envOverrides: {
      DATABASE_URL: input.smokePrimaryDatabaseUrl,
      SHADOW_DATABASE_URL: input.smokeShadowDatabaseUrl,
    },
  };
};

const ensureSmokeDatabaseVectorExtension = async (input: {
  readonly setupMode: 'compose-local' | 'host-dev';
  readonly smokePrimaryDatabaseUrl: string;
  readonly smokeShadowDatabaseUrl: string;
  readonly composeLocalSuperuserDatabaseUrl: string | undefined;
}): Promise<void> => {
  const action = resolveSmokeVectorExtensionBootstrapAction(input);

  if (action.type === 'compose-local-superuser') {
    await ensureVectorExtension(action.databaseUrls[0]);
    await ensureVectorExtension(action.databaseUrls[1]);
    return;
  }

  runSetupDbScript(action.envOverrides);
};

const ensureDisposableDatabasePrivileges = async (input: {
  readonly adminDatabaseUrl: string;
  readonly setupMode: 'compose-local' | 'host-dev';
}): Promise<void> => {
  const canCreateDatabase = await currentRoleCanCreateDatabase(input.adminDatabaseUrl)
    .catch(() => false);

  const action = resolveDisposableDatabasePrivilegeAction({
    setupMode: input.setupMode,
    canCreateDatabase,
  });

  if (action === 'ready') {
    return;
  }

  if (action === 'reject-compose-local') {
    throw new Error(
      'DATABASE_URL role cannot create disposable smoke databases. Rerun `pnpm project:setup` to repair the compose-local database role.',
    );
  }

  process.stdout.write('Repairing host-dev database role for disposable smoke databases via src/scripts/setup-db.sh.\n');
  runSetupDbScript();

  if (!(await currentRoleCanCreateDatabase(input.adminDatabaseUrl).catch(() => false))) {
    throw new Error(
      'DATABASE_URL role still cannot create disposable smoke databases after running src/scripts/setup-db.sh.',
    );
  }
};

const runSmokeScripts = (
  envOverrides: Readonly<Record<string, string>>,
): void => {
  SMOKE_SCRIPT_SEQUENCE.forEach((scriptName) => {
    runPnpmScript(scriptName, envOverrides);
  });
};

const runPnpmScript = (
  scriptName: string,
  envOverrides: Readonly<Record<string, string>>,
): void => {
  const preservedEnvKeys = Array.from(new Set([
    ...(process.env.EXOMEM_DX_PRESERVE_ENV_KEYS?.split(',').map((key) => key.trim()).filter(Boolean) ?? []),
    ...Object.keys(envOverrides),
  ])).join(',');
  const result = spawnSync('corepack', ['pnpm', 'run', scriptName], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...envOverrides,
      EXOMEM_DX_PRESERVE_ENV_KEYS: preservedEnvKeys,
    },
    stdio: 'inherit',
    shell: false,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`${scriptName} failed with exit code ${result.status}`);
  }
};

const runSetupDbScript = (
  envOverrides?: Readonly<Record<string, string>>,
): void => {
  const result = spawnSync('bash', ['./src/scripts/setup-db.sh'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ...envOverrides,
    },
    stdio: 'inherit',
    shell: false,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`src/scripts/setup-db.sh failed with exit code ${result.status}`);
  }
};

if (require.main === module) {
  void main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
