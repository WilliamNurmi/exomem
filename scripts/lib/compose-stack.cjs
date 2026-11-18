'use strict';

const {
  SETUP_MODES,
  buildWorkspaceEnvironment,
  isPrimaryGitWorktree,
  readEnvFile,
  resolveSetupMode,
  runCommand,
  runStreamingCommand,
} = require('./bootstrap.cjs');

const EMBEDDINGS_CPU_FLAG = 'EXOMEM_STACK_EMBEDDINGS_CPU';
const TRUTHY_VALUES = new Set(['1', 'true', 'yes', 'on']);
const HEALTH_WAIT_TIMEOUT_MS = 120000;
const HEALTH_WAIT_INTERVAL_MS = 2000;

const supportsComposeWaitFlag = (composeUpHelpOutput) =>
  /^[ \t]+--wait(?:[ =\t]|$)/mu.test(composeUpHelpOutput);

const resolveComposeInvocation = () => {
  try {
    runCommand('docker', ['compose', 'version']);
    const supportsWaitFlag = (() => {
      try {
        return supportsComposeWaitFlag(
          runCommand('docker', ['compose', 'up', '--help']),
        );
      } catch {
        return false;
      }
    })();

    return {
      command: 'docker',
      prefixArgs: ['compose'],
      supportsProfileFlag: true,
      supportsWaitFlag,
    };
  } catch {
    try {
      runCommand('docker-compose', ['version']);
      return {
        command: 'docker-compose',
        prefixArgs: [],
        supportsProfileFlag: false,
        supportsWaitFlag: false,
      };
    } catch {
      throw new Error(
        'Docker Compose is required. Install Docker Desktop or a compatible docker compose CLI and rerun the command.',
      );
    }
  }
};

const isTruthy = (value) =>
  TRUTHY_VALUES.has(String(value).trim().toLowerCase());

const resolveActiveServices = (environment) =>
  isTruthy(environment[EMBEDDINGS_CPU_FLAG] ?? '')
    ? ['postgres', 'embeddings-cpu']
    : ['postgres'];

const resolveProfileArgs = (input) =>
  input.composeInvocation.supportsProfileFlag &&
  isTruthy(input.environment[EMBEDDINGS_CPU_FLAG] ?? '')
    ? ['--profile', 'embeddings-cpu']
    : [];

const ensureComposeLocalContext = (input) => {
  if (!isPrimaryGitWorktree(input.cwd)) {
    throw new Error(
      'Compose-local stack commands are only supported from the primary git worktree. Secondary worktrees run in host-dev mode (`pnpm project:setup:host-dev`).',
    );
  }

  const envFile = readEnvFile(input.repoRoot);
  const setupMode = resolveSetupMode(envFile);

  if (setupMode !== SETUP_MODES.composeLocal) {
    throw new Error(
      'Compose-local stack commands require EXOMEM_SETUP_MODE=compose-local in .env. Run `pnpm project:setup` in the primary checkout or switch the workspace back to host-dev explicitly.',
    );
  }
};

const buildComposeCommandPlan = (input) => {
  const commonArgs = [
    ...input.composeInvocation.prefixArgs,
    ...resolveProfileArgs({
      composeInvocation: input.composeInvocation,
      environment: input.environment,
    }),
  ];
  const activeServices = resolveActiveServices(input.environment);

  if (input.commandName === 'up') {
    return {
      args: [
        ...commonArgs,
        'up',
        '-d',
        ...(input.composeInvocation.supportsWaitFlag ? ['--wait'] : []),
        ...activeServices,
      ],
      healthWaitServices: input.composeInvocation.supportsWaitFlag ? [] : activeServices,
    };
  }

  if (input.commandName === 'down') {
    return {
      args: [
        ...commonArgs,
        'down',
        '--remove-orphans',
      ],
      healthWaitServices: [],
    };
  }

  if (input.commandName === 'logs') {
    return {
      args: [
        ...commonArgs,
        'logs',
        '--tail',
        '200',
        ...activeServices,
      ],
      healthWaitServices: [],
    };
  }

  if (input.commandName === 'status') {
    return {
      args: [
        ...commonArgs,
        'ps',
      ],
      healthWaitServices: [],
    };
  }

  throw new Error(
    `Unsupported stack command "${input.commandName}". Expected one of: up, down, logs, status.`,
  );
};

const sleep = (ms) =>
  new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });

const parseLegacyComposeServiceHealthStatus = (psOutput, serviceName) => {
  const serviceLine = psOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && line.includes(serviceName));

  if (serviceLine === undefined) {
    return 'missing';
  }

  const normalizedLine = serviceLine.toLowerCase();
  if (
    normalizedLine.includes('unhealthy') ||
    normalizedLine.includes('exit ') ||
    normalizedLine.includes(' exited ') ||
    normalizedLine.startsWith('exited') ||
    normalizedLine.includes(' dead ')
  ) {
    return 'unhealthy';
  }

  if (normalizedLine.includes('healthy')) {
    return 'healthy';
  }

  return 'starting';
};

const waitForServicesHealthy = async (input) => {
  const deadline = Date.now() + HEALTH_WAIT_TIMEOUT_MS;

  while (Date.now() < deadline) {
    const pendingServices = input.services.filter((serviceName) => {
      const psOutput = runCommand(input.composeInvocation.command, [
        ...input.composeInvocation.prefixArgs,
        'ps',
        serviceName,
      ], {
        cwd: input.repoRoot,
        env: input.environment,
      });

      const healthStatus = parseLegacyComposeServiceHealthStatus(psOutput, serviceName);
      if (healthStatus === 'missing') {
        return true;
      }

      return healthStatus !== 'healthy';
    });

    if (pendingServices.length === 0) {
      return;
    }

    await sleep(HEALTH_WAIT_INTERVAL_MS);
  }

  throw new Error(
    `Timed out waiting for Compose services to become healthy: ${input.services.join(', ')}.`,
  );
};

const runComposeStackCommand = async (input) => {
  ensureComposeLocalContext(input);

  const environment = buildWorkspaceEnvironment({
    repoRoot: input.repoRoot,
    baseEnvironment: input.baseEnvironment,
  });
  const composeInvocation = resolveComposeInvocation();
  const commandPlan = buildComposeCommandPlan({
    commandName: input.commandName,
    composeInvocation,
    environment,
  });

  runStreamingCommand(composeInvocation.command, commandPlan.args, {
    cwd: input.repoRoot,
    env: environment,
  });

  if (commandPlan.healthWaitServices.length === 0) {
    return;
  }

  await waitForServicesHealthy({
    composeInvocation,
    repoRoot: input.repoRoot,
    services: commandPlan.healthWaitServices,
    environment,
  });
};

module.exports = {
  buildComposeCommandPlan,
  isTruthy,
  parseLegacyComposeServiceHealthStatus,
  runComposeStackCommand,
  supportsComposeWaitFlag,
};
