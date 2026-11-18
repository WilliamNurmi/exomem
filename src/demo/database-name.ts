export const DEMO_DATABASE_NAME_SUFFIX = '_demo';

const readDatabaseName = (databaseUrl: string): string => {
  const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\/+/u, ''));

  if (databaseName.length === 0) {
    throw new Error('DATABASE_URL must include a database name.');
  }

  return databaseName;
};

export const assertDemoDatabaseUrl = (databaseUrl: string): string => {
  const databaseName = readDatabaseName(databaseUrl);

  if (!databaseName.endsWith(DEMO_DATABASE_NAME_SUFFIX)) {
    throw new Error(
      `Refusing to use database "${databaseName}" as the demo workspace. ` +
        `The demo database name must end with "${DEMO_DATABASE_NAME_SUFFIX}". ` +
        'Create a demo env with `pnpm demo:init` and run demo commands with EXOMEM_ENV_FILE=.env.demo.',
    );
  }

  return databaseName;
};
