import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { relative, resolve } from 'node:path';

import { PrismaClient } from '@prisma/client';

import { parseCliArgs, readStringArg } from '../../ingestion/core/cli';

type RunManifestV3 = {
  readonly version: 3;
  readonly experimentKey: string;
  readonly experimentId: string;
  readonly experimentDir: string;
  readonly label: string | null;
  readonly runUid: string;
  readonly createdAt: string;
  readonly completedAt: string | null;
  readonly exitCode: number | null;
  readonly cwd: string;
  readonly runDir: string;
  readonly command: {
    readonly argv: readonly string[];
  };
  readonly git: {
    readonly headSha: string | null;
    readonly shortSha: string | null;
    readonly branch: string | null;
    readonly dirty: boolean;
  };
  readonly runtime: {
    readonly nodeVersion: string;
    readonly platform: string;
    readonly arch: string;
  };
};

type CapturedEnv = {
  readonly keys: readonly string[];
  readonly values: Readonly<Record<string, string>>;
};

type CommandResult = {
  readonly exitCode: number;
};

type DatabaseSnapshotV1 = {
  readonly version: 1;
  readonly capturedAt: string;
  readonly databaseUrl: string | null;
  readonly currentDatabase: string | null;
  readonly latestPrismaMigration: {
    readonly migrationName: string;
    readonly finishedAt: string | null;
    readonly checksum: string | null;
  } | null;
  readonly counts: {
    readonly sources: number;
    readonly importBatches: number;
    readonly ingestionRuns: number;
    readonly records: number;
    readonly recordVersions: number;
    readonly textChunks: number;
    readonly chunkEmbeddings: number;
  };
  readonly sources: readonly {
    readonly id: string;
    readonly key: string;
    readonly name: string;
    readonly updatedAt: string;
  }[];
  readonly latestImportBatches: readonly {
    readonly id: string;
    readonly sourceId: string;
    readonly status: string;
    readonly importLabel: string | null;
    readonly inputPath: string;
    readonly inputChecksum: string | null;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
    readonly importedAt: string;
    readonly metadata: unknown;
  }[];
  readonly latestIngestionRuns: readonly {
    readonly id: string;
    readonly importBatchId: string;
    readonly ingesterKey: string;
    readonly ingesterVersion: string;
    readonly status: string;
    readonly startedAt: string;
    readonly completedAt: string | null;
    readonly config: unknown;
    readonly metrics: unknown;
    readonly errorMessage: string | null;
  }[];
};

type ExperimentDirectory = {
  readonly experimentId: string;
  readonly experimentDir: string;
  readonly area: string;
  readonly slug: string;
  readonly dirName: string;
};

const REPO_ROOT = resolve(__dirname, '..', '..', '..');
const DEFAULT_RUNS_ROOT = resolve(REPO_ROOT, 'local', 'experiments');
const INPUT_FILE_PREFIX = 'input-';
const OUTPUT_FILE_PREFIX = 'output-';

const main = async (): Promise<void> => {
  const argv = process.argv.slice(2);
  const separatorIndex = argv.indexOf('--');
  const wrapperArgs = separatorIndex === -1 ? argv : argv.slice(0, separatorIndex);
  const commandArgv = separatorIndex === -1 ? [] : argv.slice(separatorIndex + 1);

  const args = parseCliArgs(wrapperArgs);

  if (args.has('help')) {
    printHelp();
    return;
  }

  const experimentKeyRaw = readStringArg(args, 'experiment') ?? readStringArg(args, 'exp');
  if (experimentKeyRaw === undefined || experimentKeyRaw.trim().length === 0) {
    throw new Error('Missing required --experiment=<key>.');
  }

  const experimentKey = normalizeExperimentKey(experimentKeyRaw);
  const labelRaw = readStringArg(args, 'label');
  const label = labelRaw === undefined ? null : normalizeRunLabel(labelRaw);

  const runsRoot = resolve(
    process.cwd(),
    readStringArg(args, 'runs-dir') ?? DEFAULT_RUNS_ROOT,
  );

  assertNonEmptyCommandArgv(commandArgv);

  const experimentInfo = allocateExperimentDirectory({
    runsRoot,
    experimentKey,
  });

  const runDir = experimentInfo.experimentDir;
  const runDirRelative = toRepoRelativePath(runDir);

  const gitInfo = readGitInfo();
  const runUid = buildRunUid({
    now: new Date(),
    gitShortSha: gitInfo.shortSha,
    label,
  });

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    EXOMEM_EXPERIMENT_KEY: experimentKey,
    EXOMEM_RUN_ID: experimentInfo.experimentId,
    EXOMEM_RUN_UID: runUid,
    EXOMEM_RUN_DIR: runDir,
    EXOMEM_INPUTS_DIR: runDir,
    EXOMEM_OUTPUTS_DIR: runDir,
    EXOMEM_INPUT_FILE_PREFIX: INPUT_FILE_PREFIX,
    EXOMEM_OUTPUT_FILE_PREFIX: OUTPUT_FILE_PREFIX,
    ...(label === null ? {} : { EXOMEM_RUN_LABEL: label }),
  };

  const capturedEnv = captureEnv(childEnv);
  const fileHashes = collectFileHashes(REPO_ROOT);

  writeFileSync(
    resolve(runDir, `${INPUT_FILE_PREFIX}command.json`),
    JSON.stringify({ argv: commandArgv }, null, 2) + '\n',
    'utf8',
  );
  writeFileSync(
    resolve(runDir, `${INPUT_FILE_PREFIX}command.sh`),
    `${commandArgv.map((arg) => shellEscapeArg(arg)).join(' ')}\n`,
    'utf8',
  );
  writeFileSync(
    resolve(runDir, `${INPUT_FILE_PREFIX}env.json`),
    JSON.stringify(capturedEnv, null, 2) + '\n',
    'utf8',
  );
  writeFileSync(
    resolve(runDir, `${INPUT_FILE_PREFIX}git_commit.txt`),
    gitInfo.headSha ? `${gitInfo.headSha}\n` : '',
    'utf8',
  );
  writeFileSync(
    resolve(runDir, `${INPUT_FILE_PREFIX}git_branch.txt`),
    gitInfo.branch ? `${gitInfo.branch}\n` : '',
    'utf8',
  );
  writeFileSync(
    resolve(runDir, `${INPUT_FILE_PREFIX}git_status.txt`),
    gitInfo.statusPorcelain ? `${gitInfo.statusPorcelain}\n` : '',
    'utf8',
  );
  writeFileSync(
    resolve(runDir, `${INPUT_FILE_PREFIX}git_remotes.txt`),
    gitInfo.remotes ? `${gitInfo.remotes}\n` : '',
    'utf8',
  );
  writeFileSync(
    resolve(runDir, `${INPUT_FILE_PREFIX}file_hashes.json`),
    JSON.stringify(fileHashes, null, 2) + '\n',
    'utf8',
  );

  if (gitInfo.diff !== null) {
    writeFileSync(
      resolve(runDir, `${INPUT_FILE_PREFIX}git_diff.patch`),
      `${gitInfo.diff}\n`,
      'utf8',
    );
  }

  await persistDatabaseSnapshot({
    label: 'before',
    runDir,
  });

  const createdAt = new Date().toISOString();
  const initialManifest: RunManifestV3 = {
    version: 3,
    experimentKey,
    experimentId: experimentInfo.experimentId,
    experimentDir: toRepoRelativePath(experimentInfo.experimentDir),
    label,
    runUid,
    createdAt,
    completedAt: null,
    exitCode: null,
    cwd: process.cwd(),
    runDir: runDirRelative,
    command: { argv: commandArgv },
    git: {
      headSha: gitInfo.headSha,
      shortSha: gitInfo.shortSha,
      branch: gitInfo.branch,
      dirty: gitInfo.dirty,
    },
    runtime: {
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    },
  };

  writeFileSync(
    resolve(runDir, `${INPUT_FILE_PREFIX}manifest.json`),
    JSON.stringify(initialManifest, null, 2) + '\n',
    'utf8',
  );

  const result = await runCommand({
    argv: commandArgv,
    env: childEnv,
    stdoutPath: resolve(runDir, `${OUTPUT_FILE_PREFIX}stdout.log`),
    stderrPath: resolve(runDir, `${OUTPUT_FILE_PREFIX}stderr.log`),
  });

  const finalManifest: RunManifestV3 = {
    ...initialManifest,
    completedAt: new Date().toISOString(),
    exitCode: result.exitCode,
  };

  writeFileSync(
    resolve(runDir, `${INPUT_FILE_PREFIX}manifest.json`),
    JSON.stringify(finalManifest, null, 2) + '\n',
    'utf8',
  );

  process.stdout.write(`\nExperiment run complete.\n`);
  process.stdout.write(`Run id: ${experimentInfo.experimentId}\n`);
  process.stdout.write(`Run dir: ${runDirRelative}\n`);

  process.exitCode = result.exitCode;

  await persistDatabaseSnapshot({
    label: 'after',
    runDir,
  });
};

function assertNonEmptyCommandArgv(
  argv: readonly string[],
): asserts argv is readonly [string, ...string[]] {
  if (argv.length === 0) {
    throw new Error('Missing command after "--".');
  }
}

const runCommand = async (options: {
  readonly argv: readonly [string, ...string[]];
  readonly env: NodeJS.ProcessEnv;
  readonly stdoutPath: string;
  readonly stderrPath: string;
}): Promise<CommandResult> =>
  await new Promise<CommandResult>((resolvePromise, rejectPromise) => {
    const [command, ...args] = options.argv;

    const child = spawn(command, args, {
      cwd: process.cwd(),
      env: options.env,
      stdio: ['inherit', 'pipe', 'pipe'],
    });

    const stdoutStream = createWriteStream(options.stdoutPath, { flags: 'a' });
    const stderrStream = createWriteStream(options.stderrPath, { flags: 'a' });

    child.stdout.on('data', (chunk) => {
      const data = coerceWritableChunk(chunk);
      stdoutStream.write(data);
      process.stdout.write(data);
    });
    child.stderr.on('data', (chunk) => {
      const data = coerceWritableChunk(chunk);
      stderrStream.write(data);
      process.stderr.write(data);
    });

    child.on('error', (error) => {
      stdoutStream.end();
      stderrStream.end();
      rejectPromise(error);
    });

    child.on('close', (code) => {
      stdoutStream.end();
      stderrStream.end();
      resolvePromise({ exitCode: code ?? 1 });
    });
  });

const normalizeExperimentKey = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error('Experiment key must be non-empty.');
  }

  if (trimmed.startsWith('/') || trimmed.includes('..')) {
    throw new Error(`Invalid experiment key "${value}".`);
  }

  const normalized = trimmed.replace(/\\/g, '/');
  const isValid = /^[a-zA-Z0-9][a-zA-Z0-9/_-]*$/.test(normalized);

  if (!isValid) {
    throw new Error(
      `Invalid experiment key "${value}". Use only letters, numbers, '/', '_' and '-'.`,
    );
  }

  return normalized;
};

const normalizeRunLabel = (value: string): string => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new Error('Label must be non-empty when provided.');
  }

  const normalized = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .replace(/-+$/, '');

  if (normalized.length === 0) {
    throw new Error(`Label "${value}" normalizes to empty.`);
  }

  return normalized;
};

const buildRunUid = (options: {
  readonly now: Date;
  readonly gitShortSha: string | null;
  readonly label: string | null;
}): string => {
  const timestamp = formatIsoForPath(options.now.toISOString());
  const gitSegment = options.gitShortSha ?? 'nogit';
  const randomSegment = randomBytes(3).toString('hex');
  const labelSegment = options.label === null ? '' : `-${options.label}`;

  return `${timestamp}-${gitSegment}-${randomSegment}${labelSegment}`;
};

const formatIsoForPath = (iso: string): string =>
  iso
    .replace('T', '-T')
    .replace(/:/g, '-');

const coerceWritableChunk = (chunk: unknown): string | Uint8Array => {
  if (typeof chunk === 'string') {
    return chunk;
  }

  if (chunk instanceof Uint8Array) {
    return chunk;
  }

  return String(chunk);
};

const persistDatabaseSnapshot = async (options: {
  readonly label: 'before' | 'after';
  readonly runDir: string;
}): Promise<void> => {
  const result = await captureDatabaseSnapshot();
  const jsonPath = resolve(
    options.runDir,
    `${INPUT_FILE_PREFIX}database.${options.label}.json`,
  );

  if (result.ok) {
    writeFileSync(jsonPath, JSON.stringify(result.snapshot, null, 2) + '\n', 'utf8');
    return;
  }

  writeFileSync(
    resolve(
      options.runDir,
      `${INPUT_FILE_PREFIX}database.${options.label}.error.txt`,
    ),
    `${result.error}\n`,
    'utf8',
  );
};

const captureDatabaseSnapshot = async (): Promise<
  | { readonly ok: true; readonly snapshot: DatabaseSnapshotV1 }
  | { readonly ok: false; readonly error: string }
> => {
  const databaseUrlRaw = process.env.DATABASE_URL;

  if (databaseUrlRaw === undefined || databaseUrlRaw.trim().length === 0) {
    return { ok: false, error: 'DATABASE_URL is not set.' };
  }

  const databaseUrl = sanitizeDatabaseUrl(databaseUrlRaw);
  const prisma = new PrismaClient();

  try {
    const currentDatabase = await readCurrentDatabase(prisma);
    const latestPrismaMigration = await readLatestPrismaMigration(prisma);
    const counts = await readTableCounts(prisma);
    const sources = await prisma.source.findMany({
      select: {
        id: true,
        key: true,
        name: true,
        updatedAt: true,
      },
      orderBy: {
        key: 'asc',
      },
    });
    const latestImportBatches = await prisma.importBatch.findMany({
      select: {
        id: true,
        sourceId: true,
        status: true,
        importLabel: true,
        inputPath: true,
        inputChecksum: true,
        startedAt: true,
        completedAt: true,
        importedAt: true,
        metadata: true,
      },
      orderBy: {
        importedAt: 'desc',
      },
      take: 20,
    });
    const latestIngestionRuns = await prisma.ingestionRun.findMany({
      select: {
        id: true,
        importBatchId: true,
        ingesterKey: true,
        ingesterVersion: true,
        status: true,
        startedAt: true,
        completedAt: true,
        config: true,
        metrics: true,
        errorMessage: true,
      },
      orderBy: {
        startedAt: 'desc',
      },
      take: 20,
    });

    const snapshot: DatabaseSnapshotV1 = {
      version: 1,
      capturedAt: new Date().toISOString(),
      databaseUrl,
      currentDatabase,
      latestPrismaMigration,
      counts,
      sources: sources.map((row) => ({
        id: row.id,
        key: row.key,
        name: row.name,
        updatedAt: row.updatedAt.toISOString(),
      })),
      latestImportBatches: latestImportBatches.map((row) => ({
        id: row.id,
        sourceId: row.sourceId,
        status: row.status,
        importLabel: row.importLabel,
        inputPath: row.inputPath,
        inputChecksum: row.inputChecksum,
        startedAt: row.startedAt ? row.startedAt.toISOString() : null,
        completedAt: row.completedAt ? row.completedAt.toISOString() : null,
        importedAt: row.importedAt.toISOString(),
        metadata: redactSecrets(row.metadata),
      })),
      latestIngestionRuns: latestIngestionRuns.map((row) => ({
        id: row.id,
        importBatchId: row.importBatchId,
        ingesterKey: row.ingesterKey,
        ingesterVersion: row.ingesterVersion,
        status: row.status,
        startedAt: row.startedAt.toISOString(),
        completedAt: row.completedAt ? row.completedAt.toISOString() : null,
        config: redactSecrets(row.config),
        metrics: redactSecrets(row.metrics),
        errorMessage: row.errorMessage,
      })),
    };

    return { ok: true, snapshot };
  } catch (error) {
    return { ok: false, error: errorToString(error) };
  } finally {
    await prisma.$disconnect();
  }
};

const readCurrentDatabase = async (prisma: PrismaClient): Promise<string | null> => {
  const rows = await prisma.$queryRawUnsafe<readonly { readonly name: string }[]>(
    'SELECT current_database()::text AS name',
  );
  if (rows.length === 0) {
    return null;
  }

  return rows[0].name;
};

const readLatestPrismaMigration = async (
  prisma: PrismaClient,
): Promise<DatabaseSnapshotV1['latestPrismaMigration']> => {
  try {
    const rows = await prisma.$queryRawUnsafe<
      readonly { readonly migrationName: string; readonly finishedAt: Date | null; readonly checksum: string | null }[]
    >(
      `
        SELECT
          migration_name::text AS "migrationName",
          finished_at AS "finishedAt",
          checksum::text AS "checksum"
        FROM _prisma_migrations
        ORDER BY finished_at DESC NULLS LAST, started_at DESC
        LIMIT 1
      `,
    );

    if (rows.length === 0) {
      return null;
    }

    const first = rows[0];

    return {
      migrationName: first.migrationName,
      finishedAt: first.finishedAt ? first.finishedAt.toISOString() : null,
      checksum: first.checksum,
    };
  } catch {
    return null;
  }
};

const readTableCounts = async (prisma: PrismaClient): Promise<DatabaseSnapshotV1['counts']> => {
  const [
    sources,
    importBatches,
    ingestionRuns,
    records,
    recordVersions,
    textChunks,
    chunkEmbeddings,
  ] = await Promise.all([
    prisma.source.count(),
    prisma.importBatch.count(),
    prisma.ingestionRun.count(),
    prisma.record.count(),
    prisma.recordVersion.count(),
    prisma.textChunk.count(),
    prisma.chunkEmbedding.count(),
  ]);

  return {
    sources,
    importBatches,
    ingestionRuns,
    records,
    recordVersions,
    textChunks,
    chunkEmbeddings,
  };
};

const redactSecrets = (value: unknown): unknown => redactValue(value);

const redactValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item));
  }

  if (!isPlainObject(value)) {
    return value;
  }

  return Object.entries(value).reduce<Record<string, unknown>>(
    (accumulator, [key, innerValue]) => ({
      ...accumulator,
      [key]: shouldRedactKey(key) ? '[REDACTED]' : redactValue(innerValue),
    }),
    {},
  );
};

const shouldRedactKey = (key: string): boolean =>
  /(^|_)(key|token|secret|password|pass|pwd)($|_)/u.test(normalizeKeyForRedaction(key));

const normalizeKeyForRedaction = (key: string): string =>
  key
    .replace(/([a-z0-9])([A-Z])/gu, '$1_$2')
    .replace(/[^a-z0-9]+/giu, '_')
    .toLowerCase();

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const errorToString = (value: unknown): string => {
  if (value instanceof Error) {
    return value.stack ?? value.message;
  }

  return String(value);
};

const captureEnv = (env: NodeJS.ProcessEnv): CapturedEnv => {
  const keys = Object.keys(env).sort((left, right) => left.localeCompare(right));
  const values = keys
    .filter((key) => shouldCaptureEnvKey(key))
    .reduce<Readonly<Record<string, string>>>(
      (accumulator, key) => ({
        ...accumulator,
        [key]: sanitizeEnvValue(key, env[key]),
      }),
      {},
    );

  return { keys, values };
};

const shouldCaptureEnvKey = (key: string): boolean =>
  key.startsWith('EXOMEM_') ||
  key.startsWith('EMBEDDING_') ||
  key.startsWith('RERANK_') ||
  key === 'DATABASE_URL' ||
  key === 'SHADOW_DATABASE_URL' ||
  key === 'DATA_DIR' ||
  key === 'OPENAI_ORG_ID' ||
  key === 'EXTERNAL_EMBEDDINGS_ENDPOINT';

const sanitizeEnvValue = (key: string, value: string | undefined): string => {
  if (value === undefined) {
    return '';
  }

  if (isSensitiveEnvKey(key)) {
    return '[REDACTED]';
  }

  if (key === 'DATABASE_URL' || key === 'SHADOW_DATABASE_URL') {
    return sanitizeDatabaseUrl(value);
  }

  return value;
};

const isSensitiveEnvKey = (key: string): boolean =>
  /(^|_)(KEY|TOKEN|SECRET|PASSWORD|PASS|PWD)($|_)/i.test(key);

const sanitizeDatabaseUrl = (value: string): string => {
  try {
    const url = new URL(value);
    const userInfo = url.username ? `${url.username}@` : '';
    const port = url.port ? `:${url.port}` : '';
    return `${url.protocol}//${userInfo}${url.hostname}${port}${url.pathname}`;
  } catch {
    return '[UNPARSEABLE_DATABASE_URL]';
  }
};

const collectFileHashes = (repoRoot: string): Readonly<Record<string, string>> => {
  const candidates = [
    'package.json',
    'pnpm-lock.yaml',
    'tsconfig.json',
    'config/parameter-registry.json',
    'prisma/schema.prisma',
    'src/scripts/python/embedding-service/uv.lock',
  ];

  return candidates.reduce<Readonly<Record<string, string>>>((accumulator, relativePath) => {
    const absolutePath = resolve(repoRoot, relativePath);
    if (!existsSync(absolutePath)) {
      return accumulator;
    }

    const digest = sha256File(absolutePath);
    return {
      ...accumulator,
      [relativePath]: digest,
    };
  }, {});
};

const sha256File = (absolutePath: string): string => {
  const buffer = readFileSync(absolutePath);
  return createHash('sha256').update(buffer).digest('hex');
};

const readGitInfo = (): {
  readonly headSha: string | null;
  readonly shortSha: string | null;
  readonly branch: string | null;
  readonly statusPorcelain: string | null;
  readonly remotes: string | null;
  readonly dirty: boolean;
  readonly diff: string | null;
} => {
  const headSha = runOptional('git', ['rev-parse', 'HEAD']);
  const shortSha = runOptional('git', ['rev-parse', '--short', 'HEAD']);
  const branch = runOptional('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
  const statusPorcelain = runOptional('git', ['status', '--porcelain']);
  const remotes = runOptional('git', ['remote', '-v']);
  const dirty = statusPorcelain !== null && statusPorcelain.trim().length > 0;
  const diff = dirty ? runOptional('git', ['diff']) : null;

  return {
    headSha,
    shortSha,
    branch: branch === 'HEAD' ? null : branch,
    statusPorcelain,
    remotes,
    dirty,
    diff,
  };
};

const runOptional = (command: string, args: readonly string[]): string | null => {
  const result = spawnSync(command, args, {
    cwd: process.cwd(),
    encoding: 'utf8',
  });

  if (result.status !== 0 || result.error) {
    return null;
  }

  const trimmed = result.stdout.toString().trim();
  return trimmed.length === 0 ? '' : trimmed;
};

const toRepoRelativePath = (absolutePath: string): string => {
  const candidate = relative(REPO_ROOT, absolutePath);
  if (candidate.length === 0) {
    return '.';
  }

  if (candidate.startsWith('..')) {
    return absolutePath;
  }

  return candidate;
};

const allocateExperimentDirectory = (options: {
  readonly runsRoot: string;
  readonly experimentKey: string;
}): ExperimentDirectory => {
  const split = splitExperimentKey(options.experimentKey);
  const areaDir = resolve(options.runsRoot, split.area);

  mkdirSync(areaDir, { recursive: true });

  const startId = allocateNextExperimentId(areaDir);

  return createExperimentDirectory({
    area: split.area,
    slug: split.slug,
    areaDir,
    startId,
  });
};

const splitExperimentKey = (
  experimentKey: string,
): { readonly area: string; readonly slug: string } => {
  const segments = experimentKey.split('/').filter((segment) => segment.trim().length > 0);
  if (segments.length === 0) {
    throw new Error(`Invalid experiment key "${experimentKey}".`);
  }

  const area = segments[0];
  const rest = segments.slice(1);
  const slug = (rest.length === 0 ? area : rest.join('-')).trim();

  if (slug.length === 0) {
    throw new Error(`Invalid experiment key "${experimentKey}".`);
  }

  return { area, slug };
};

const allocateNextExperimentId = (areaDir: string): number => {
  const idsFromFs = existsSync(areaDir)
    ? readdirSync(areaDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => parseExperimentDir(entry.name))
        .filter(
          (entry): entry is NonNullable<ReturnType<typeof parseExperimentDir>> =>
            entry !== null,
        )
        .map((entry) => entry.id)
    : [];

  const maxId = idsFromFs.reduce((max, value) => Math.max(max, value), 0);
  return maxId + 1;
};

const parseExperimentDir = (dirName: string): { readonly id: number } | null => {
  const match = /^(\d{3})-/u.exec(dirName);
  if (match === null) {
    return null;
  }

  const id = Number(match[1]);
  if (!Number.isInteger(id) || id <= 0) {
    return null;
  }

  return { id };
};

const createExperimentDirectory = (options: {
  readonly area: string;
  readonly slug: string;
  readonly areaDir: string;
  readonly startId: number;
}): ExperimentDirectory => {
  const attempt = (id: number): ExperimentDirectory => {
    if (id > 999) {
      throw new Error(
        `Exceeded experiment id limit for area "${options.area}" (id=${id}).`,
      );
    }

    const experimentId = formatExperimentId(id);
    const dirName = `${experimentId}-${options.slug}`;
    const experimentDir = resolve(options.areaDir, dirName);

    try {
      mkdirSync(experimentDir);
    } catch (error) {
      if (isAlreadyExistsError(error)) {
        return attempt(id + 1);
      }

      throw error;
    }

    return {
      experimentId,
      experimentDir,
      area: options.area,
      slug: options.slug,
      dirName,
    };
  };

  return attempt(options.startId);
};

const formatExperimentId = (id: number): string => String(id).padStart(3, '0');

const isAlreadyExistsError = (error: unknown): boolean =>
  isErrnoException(error) && error.code === 'EEXIST';

const isErrnoException = (error: unknown): error is NodeJS.ErrnoException =>
  typeof error === 'object' && error !== null && 'code' in error;

const shellEscapeArg = (arg: string): string => {
  if (arg.length > 0 && /^[a-zA-Z0-9_./:-]+$/u.test(arg)) {
    return arg;
  }

  const escaped = arg.replace(/'/g, "'\\''");
  return `'${escaped}'`;
};

const printHelp = (): void => {
  process.stdout.write(`
Usage:
  pnpm exp:run --experiment=<key> [--label=<slug>] [--runs-dir=<path>] -- <command...>

Examples:
  pnpm exp:run --experiment=retrieval/messenger-window-profiles --label=topk20 -- \\
    ./dx ts-node src/scripts/eval-messenger-retrieval.ts --include-all-profiles --top-k=20

Notes:
  - Each run creates one folder: local/experiments/<area>/<NNN>-<slug>/.
  - The runner writes input-* and output-* files into that folder.
  - The runner sets EXOMEM_{INPUTS_DIR,OUTPUTS_DIR} to the run folder.
`);
};

void main();
