'use strict';

const { spawnSync } = require('node:child_process');
const { existsSync, readFileSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { delimiter } = require('node:path');
const { platform } = require('node:process');
const DX_PRESERVE_ENV_KEYS = 'EXOMEM_DX_PRESERVE_ENV_KEYS';
const ENV_FILE_ENV_KEY = 'EXOMEM_ENV_FILE';
const DEFAULT_ENV_FILE_NAME = '.env';

const SETUP_MODES = Object.freeze({
  composeLocal: 'compose-local',
  hostDev: 'host-dev',
});

const HOME_BREW_FORMULAS = Object.freeze([
  'node@22',
  'postgresql@16',
]);

const readTextFile = (filePath) =>
  readFileSync(filePath, 'utf8');

const parseEnvFile = (filePath) => {
  if (!existsSync(filePath)) {
    return {};
  }

  return parseEnvContent(readTextFile(filePath));
};

// `KEY=value` or `export KEY=value`; blank lines, comments and anything else are not assignments.
const ENV_ASSIGNMENT_PATTERN = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*?)\s*$/u;

const readEnvAssignment = (line) => {
  const assignment = ENV_ASSIGNMENT_PATTERN.exec(line);

  return assignment === null ? null : { key: assignment[1], value: assignment[2] };
};

const splitLines = (contents) => contents.split(/\r?\n/u);

const unquote = (value) =>
  /^(['"]).*\1$/u.test(value) && value.length >= 2 ? value.slice(1, -1) : value;

// Later assignments of the same key win, as in a shell.
const parseEnvContent = (contents) =>
  Object.fromEntries(
    splitLines(contents)
      .map(readEnvAssignment)
      .filter((assignment) => assignment !== null)
      .map(({ key, value }) => [key, unquote(value)]),
  );

const resolvePathKey = (environment) =>
  Object.keys(environment).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';

const uniqueValues = (values) =>
  values.filter((value, index) => values.indexOf(value) === index);

const parsePreservedEnvironmentKeys = (environment) =>
  uniqueValues(
    (environment[DX_PRESERVE_ENV_KEYS] ?? '')
      .split(',')
      .map((key) => key.trim())
      .filter((key) => key.length > 0),
  );

const pickEnvironmentEntries = (environment, keys) =>
  keys.reduce((accumulator, key) => {
    if (environment[key] === undefined) {
      return accumulator;
    }

    return {
      ...accumulator,
      [key]: environment[key],
    };
  }, {});

const prependPathEntries = (environment, entries) => {
  const pathKey = resolvePathKey(environment);
  const currentEntries = (environment[pathKey] ?? '')
    .split(delimiter)
    .filter((entry) => entry.length > 0);
  const nextEntries = uniqueValues([
    ...entries.filter((entry) => entry.length > 0),
    ...currentEntries,
  ]);

  return {
    ...environment,
    [pathKey]: nextEntries.join(delimiter),
  };
};

const lookupHomebrewFormulaBins = () => {
  if (platform !== 'darwin') {
    return [];
  }

  const brewCheck = spawnSync('brew', ['--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: false,
  });

  if (brewCheck.error || brewCheck.status !== 0) {
    return [];
  }

  return HOME_BREW_FORMULAS.map((formula) => {
    const result = spawnSync('brew', ['--prefix', formula], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });

    if (result.error || result.status !== 0) {
      return undefined;
    }

    const formulaPrefix = result.stdout.trim();
    if (formulaPrefix.length === 0) {
      return undefined;
    }

    return join(formulaPrefix, 'bin');
  }).filter((entry) => entry !== undefined);
};

const UV_EXCLUDE_NEWER_DEFAULT_AGE_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;

const buildUvExcludeNewerDefault = () =>
  new Date(Date.now() - UV_EXCLUDE_NEWER_DEFAULT_AGE_MILLISECONDS)
    .toISOString()
    .replace(/\.\d{3}Z$/u, 'Z');

// EXOMEM_ENV_FILE selects an alternative env file (for example `.env.demo` for the
// demo workspace); a configured but missing file is an error so a typo never falls
// back to the owner's `.env`.
const resolveWorkspaceEnvPath = (repoRoot, environment = process.env) => {
  const configured = environment[ENV_FILE_ENV_KEY]?.trim();

  if (configured === undefined || configured.length === 0) {
    return join(repoRoot, DEFAULT_ENV_FILE_NAME);
  }

  const envPath = resolve(repoRoot, configured);
  if (!existsSync(envPath)) {
    throw new Error(`${ENV_FILE_ENV_KEY}=${configured} does not exist (resolved to ${envPath}).`);
  }

  return envPath;
};

const buildWorkspaceEnvironment = (input) => {
  const envPath = resolveWorkspaceEnvPath(input.repoRoot, input.baseEnvironment);
  const envFromFile = parseEnvFile(envPath);
  const preservedEnvironmentOverrides = pickEnvironmentEntries(
    input.baseEnvironment,
    parsePreservedEnvironmentKeys(input.baseEnvironment),
  );
  const mergedEnvironment = {
    ...input.baseEnvironment,
    ...envFromFile,
    ...preservedEnvironmentOverrides,
  };
  const workspaceEnvironment = mergedEnvironment.UV_EXCLUDE_NEWER === undefined
    ? {
        ...mergedEnvironment,
        UV_EXCLUDE_NEWER: buildUvExcludeNewerDefault(),
      }
    : mergedEnvironment;

  return prependPathEntries(workspaceEnvironment, [
    join(input.repoRoot, 'node_modules', '.bin'),
    ...lookupHomebrewFormulaBins(),
  ]);
};

const resolvePlatformCommand = (command) => {
  if (process.platform !== 'win32') {
    return command;
  }

  if (command.endsWith('.cmd') || command.endsWith('.exe') || command.endsWith('.bat')) {
    return command;
  }

  if (command === 'pnpm' || command === 'npm' || command === 'npx' || command === 'corepack') {
    return `${command}.cmd`;
  }

  return command;
};

const resolveCommandInvocation = (command, args = []) => {
  if (command === 'pnpm') {
    return {
      command: resolvePlatformCommand('corepack'),
      args: ['pnpm', ...args],
    };
  }

  return {
    command: resolvePlatformCommand(command),
    args,
  };
};

const runCommand = (command, args, options = {}) => {
  const invocation = resolveCommandInvocation(command, args);
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    shell: false,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    const output = (result.stderr || result.stdout || '').trim();
    throw new Error(`${command} ${args.join(' ')} failed: ${output}`);
  }

  return result.stdout.trim();
};

const runStreamingCommand = (command, args, options = {}) => {
  const invocation = resolveCommandInvocation(command, args);
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: options.cwd,
    env: options.env,
    stdio: 'inherit',
    shell: false,
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`);
  }
};

const fileExists = (filePath) =>
  existsSync(filePath);

const readEnvFile = (repoRoot, environment = process.env) =>
  parseEnvFile(resolveWorkspaceEnvPath(repoRoot, environment));

const resolveSetupMode = (environment) => {
  const mode = environment.EXOMEM_SETUP_MODE;

  if (mode === undefined || mode.trim().length === 0) {
    return undefined;
  }

  if (mode !== SETUP_MODES.composeLocal && mode !== SETUP_MODES.hostDev) {
    throw new Error(
      `Unsupported EXOMEM_SETUP_MODE "${mode}". Expected "${SETUP_MODES.composeLocal}" or "${SETUP_MODES.hostDev}".`,
    );
  }

  return mode;
};

const ensureCommandAvailable = (command) => {
  const invocation = resolveCommandInvocation(command, ['--version']);
  const result = spawnSync(invocation.command, invocation.args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    shell: false,
  });

  if (result.error || result.status !== 0) {
    throw new Error(`Required command "${command}" is not available on PATH.`);
  }
};

// Rewrites assignments of the given keys in place and adds the missing ones at the end;
// every other line, comments included, is kept as written.
const updateEnvContent = (content, updates) => {
  const lines = withoutTrailingBlankLines(splitLines(content));
  const assignedKeys = new Set(
    lines.map(readEnvAssignment).filter((assignment) => assignment !== null).map(({ key }) => key),
  );
  const rewrittenLines = lines.map((line) => {
    const assignment = readEnvAssignment(line);

    return assignment !== null && Object.hasOwn(updates, assignment.key)
      ? `${assignment.key}=${updates[assignment.key]}`
      : line;
  });
  const addedLines = Object.entries(updates)
    .filter(([key]) => !assignedKeys.has(key))
    .map(([key, value]) => `${key}=${value}`);

  return `${[...rewrittenLines, ...addedLines].join('\n')}\n`;
};

const withoutTrailingBlankLines = (lines) => {
  const lastContentIndex = lines.findLastIndex((line) => line.trim().length > 0);

  return lines.slice(0, lastContentIndex + 1);
};

const writeEnvFile = (filePath, content) => {
  writeFileSync(filePath, content, 'utf8');
};

const isPrimaryGitWorktree = (cwd) => {
  const repoRoot = runCommand('git', ['rev-parse', '--show-toplevel'], { cwd });
  const commonDir = runCommand('git', ['rev-parse', '--git-common-dir'], { cwd });
  const commonRoot = resolve(cwd, commonDir, '..');

  return resolve(repoRoot) === commonRoot;
};

module.exports = {
  ENV_FILE_ENV_KEY,
  SETUP_MODES,
  buildWorkspaceEnvironment,
  ensureCommandAvailable,
  fileExists,
  isPrimaryGitWorktree,
  parseEnvContent,
  parseEnvFile,
  readEnvFile,
  readTextFile,
  resolveCommandInvocation,
  resolvePlatformCommand,
  resolveSetupMode,
  resolveWorkspaceEnvPath,
  runCommand,
  runStreamingCommand,
  updateEnvContent,
  writeEnvFile,
};
