#!/usr/bin/env node
'use strict';

const { resolve, join } = require('node:path');

const {
  SETUP_MODES,
  buildWorkspaceEnvironment,
  fileExists,
  isPrimaryGitWorktree,
  parseEnvFile,
  resolveSetupMode,
  runStreamingCommand,
  writeEnvFile,
} = require('./lib/bootstrap.cjs');
const { runComposeStackCommand } = require('./lib/compose-stack.cjs');
const { ensureMcpToken, MCP_TOKEN_ENV_KEY } = require('./lib/mcp-token.cjs');

const COMPOSE_LOCAL_OVERLAY_PATH = ['config', 'setup', 'compose-local.env'];
const IMMUTABLE_COMPOSE_LOCAL_KEYS = [
  'EXOMEM_SETUP_MODE',
  'DATABASE_URL',
  'SHADOW_DATABASE_URL',
  'EXOMEM_EMBEDDINGS_ENDPOINT',
];
const HOST_DEV_SCAFFOLD_KEYS = [
  'DATA_DIR',
  'DATABASE_URL',
  'SHADOW_DATABASE_URL',
];
const COMPOSE_LOCAL_SCAFFOLD_KEYS = [
  'DATA_DIR',
  'DATABASE_URL',
  'SHADOW_DATABASE_URL',
  'EXOMEM_EMBEDDINGS_ENDPOINT',
  'RERANK_ENDPOINT',
];

const parseArguments = (argv) => {
  const requestedModeIndex = argv.indexOf('--mode');
  if (requestedModeIndex === -1) {
    return {
      mode: SETUP_MODES.composeLocal,
    };
  }

  const requestedMode = argv[requestedModeIndex + 1];
  if (requestedMode !== SETUP_MODES.composeLocal && requestedMode !== SETUP_MODES.hostDev) {
    throw new Error(
      `Invalid --mode value "${requestedMode ?? ''}". Expected "${SETUP_MODES.composeLocal}" or "${SETUP_MODES.hostDev}".`,
    );
  }

  return {
    mode: requestedMode,
  };
};

// A secondary git worktree would otherwise share the primary checkout's databases
// and data, so it is set up only in host-dev mode and from its own .env.
const assertSetupModeSupportedInWorktree = (input) => {
  if (input.isPrimaryWorktree) {
    return;
  }

  if (input.mode === SETUP_MODES.composeLocal) {
    throw new Error(
      'Compose-local setup is only supported from the primary git worktree. Use `pnpm project:setup:host-dev` in secondary worktrees.',
    );
  }

  if (!input.hasEnvFile) {
    throw new Error(
      [
        'This secondary git worktree has no .env yet.',
        'Write one whose DATABASE_URL, SHADOW_DATABASE_URL, DATA_DIR and EXOMEM_EMBEDDINGS_ENDPOINT differ from the primary checkout,',
        'then rerun `pnpm project:setup:host-dev`.',
      ].join(' '),
    );
  }
};

const pickEnvEntries = (environment, keys) =>
  keys.reduce((accumulator, key) => {
    if (environment[key] === undefined) {
      return accumulator;
    }

    return {
      ...accumulator,
      [key]: environment[key],
    };
  }, {});

const formatEnvEntries = (entries) =>
  `${Object.entries(entries).map(([key, value]) => `${key}=${value}`).join('\n')}\n`;

const buildEnvScaffold = (input) => {
  const exampleEnv = parseEnvFile(join(input.repoRoot, '.env.example'));
  if (input.mode === SETUP_MODES.hostDev) {
    return formatEnvEntries({
      ...pickEnvEntries(exampleEnv, HOST_DEV_SCAFFOLD_KEYS),
      EXOMEM_SETUP_MODE: SETUP_MODES.hostDev,
    });
  }

  const composeOverlay = parseEnvFile(join(input.repoRoot, ...COMPOSE_LOCAL_OVERLAY_PATH));
  return formatEnvEntries({
    ...pickEnvEntries(exampleEnv, COMPOSE_LOCAL_SCAFFOLD_KEYS),
    ...pickEnvEntries(composeOverlay, COMPOSE_LOCAL_SCAFFOLD_KEYS),
    EXOMEM_SETUP_MODE: SETUP_MODES.composeLocal,
  });
};

const findComposeLocalScaffoldMismatches = (existingEnv, composeOverlay) =>
  IMMUTABLE_COMPOSE_LOCAL_KEYS.filter(
    (key) => (existingEnv[key] ?? '') !== (composeOverlay[key] ?? ''),
  );

const validateExistingEnv = (input) => {
  const envPath = join(input.repoRoot, '.env');
  const existingEnv = parseEnvFile(envPath);
  const existingMode = resolveSetupMode(existingEnv);

  if (existingMode !== input.mode) {
    throw new Error(
      [
        `Existing .env is configured for ${existingMode ?? 'an unspecified legacy mode'}, but this command targets ${input.mode}.`,
        input.mode === SETUP_MODES.composeLocal
          ? 'Remove .env and rerun `pnpm project:setup`, or explicitly update .env to the compose-local scaffold.'
          : 'Remove .env and rerun `pnpm project:setup:host-dev`, or explicitly set EXOMEM_SETUP_MODE=host-dev.',
      ].join(' '),
    );
  }

  if (input.mode !== SETUP_MODES.composeLocal) {
    return;
  }

  const composeOverlay = parseEnvFile(join(input.repoRoot, ...COMPOSE_LOCAL_OVERLAY_PATH));
  const mismatchedKeys = findComposeLocalScaffoldMismatches(existingEnv, composeOverlay);

  if (mismatchedKeys.length > 0) {
    throw new Error(
      [
        'Existing .env is marked as compose-local but does not match the checked-in compose-local scaffold.',
        `Mismatched keys: ${mismatchedKeys.join(', ')}.`,
        'Delete .env and rerun `pnpm project:setup`, or align those keys manually before retrying.',
      ].join(' '),
    );
  }
};

const ensureEnvFile = (input) => {
  const envPath = join(input.repoRoot, '.env');
  if (!fileExists(envPath)) {
    writeEnvFile(envPath, buildEnvScaffold(input));
    process.stdout.write(`Created ${envPath} for ${input.mode}.\n`);
    return;
  }

  validateExistingEnv(input);
  process.stdout.write(`Using existing ${envPath} for ${input.mode}.\n`);
};

const ensureMcpTokenInEnv = (repoRoot) => {
  const result = ensureMcpToken(join(repoRoot, '.env'));

  if (result.changed) {
    process.stdout.write(`Generated ${MCP_TOKEN_ENV_KEY} for the HTTP MCP server (pnpm mcp:http).\n`);
  }
};

const runComposeLocalSetup = async (repoRoot) => {
  const environment = buildWorkspaceEnvironment({
    repoRoot,
    baseEnvironment: process.env,
  });

  runStreamingCommand('pnpm', ['install'], {
    cwd: repoRoot,
    env: environment,
  });

  await runComposeStackCommand({
    repoRoot,
    cwd: repoRoot,
    baseEnvironment: process.env,
    commandName: 'up',
  });

  runStreamingCommand(process.execPath, [join(repoRoot, 'dx'), 'prisma', 'generate'], {
    cwd: repoRoot,
    env: environment,
  });
  runStreamingCommand(process.execPath, [join(repoRoot, 'dx'), 'prisma', 'migrate', 'deploy'], {
    cwd: repoRoot,
    env: environment,
  });
  runStreamingCommand(process.execPath, [join(repoRoot, 'dx'), 'ts-node', 'src/scripts/project-doctor.ts'], {
    cwd: repoRoot,
    env: environment,
  });
};

const runHostDevSetup = (repoRoot) => {
  runStreamingCommand('bash', ['./src/scripts/setup.sh'], {
    cwd: repoRoot,
    env: buildWorkspaceEnvironment({
      repoRoot,
      baseEnvironment: process.env,
    }),
  });
};

const main = async () => {
  const repoRoot = resolve(__dirname, '..');
  const isPrimaryWorktree = isPrimaryGitWorktree(repoRoot);

  try {
    const args = parseArguments(process.argv.slice(2));
    assertSetupModeSupportedInWorktree({
      mode: args.mode,
      isPrimaryWorktree,
      hasEnvFile: fileExists(join(repoRoot, '.env')),
    });

    ensureEnvFile({
      repoRoot,
      mode: args.mode,
    });
    ensureMcpTokenInEnv(repoRoot);

    if (args.mode === SETUP_MODES.composeLocal) {
      await runComposeLocalSetup(repoRoot);
    } else {
      runHostDevSetup(repoRoot);
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
};

if (require.main === module) {
  void main();
}

module.exports = {
  assertSetupModeSupportedInWorktree,
  buildEnvScaffold,
  findComposeLocalScaffoldMismatches,
};
