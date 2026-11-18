import { spawnSync } from 'child_process';
import { existsSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

import { REPOSITORY_ROOT } from '../config/repository-paths';
import {
  describeExtensions,
  discoverExtensions,
  EXTENSIONS_DIRECTORY,
  resolveExtensionCommand,
} from '../extensions/manifest';

// Runner for private extensions (docs/extensions.md):
//   pnpm ext                    list the extension commands on this machine
//   pnpm ext <command> [args]   run one of them
//   pnpm ext:check              typecheck and lint the extensions against the current source
//   pnpm ext:test               run their tests
// `check` and `test` succeed when no extensions exist, so the public checks can chain them.
const EXTENSIONS_TSCONFIG_PATH = join(REPOSITORY_ROOT, 'tsconfig.extensions.json');
const TEST_FILE_SUFFIX = '.test.ts';
const TS_NODE_REGISTER = 'ts-node/register';

const main = (): void => {
  const cliArguments = process.argv.slice(2);
  const [commandName, ...commandArguments] = cliArguments;

  if (commandName === '--check') {
    exitWith(checkExtensions());
    return;
  }

  if (commandName === '--test') {
    exitWith(testExtensions());
    return;
  }

  const extensions = discoverExtensions();

  if (cliArguments.length === 0) {
    process.stdout.write(`${describeExtensions(extensions)}\n`);
    return;
  }

  const command = resolveExtensionCommand(extensions, commandName);

  exitWith(runNode(['--require', TS_NODE_REGISTER, command.scriptPath, ...withoutSeparator(commandArguments)]));
};

const checkExtensions = (): number => {
  if (!hasExtensions()) {
    process.stdout.write('No private extensions to check.\n');
    return 0;
  }

  // Validates every manifest before compiling.
  discoverExtensions();

  const typecheckStatus = runBinary('tsc', ['--noEmit', '--project', EXTENSIONS_TSCONFIG_PATH]);

  return typecheckStatus !== 0
    ? typecheckStatus
    : runBinary('eslint', [
        relative(REPOSITORY_ROOT, EXTENSIONS_DIRECTORY),
        '--ext',
        '.ts',
        '--no-ignore',
        '--parser-options',
        `project:${EXTENSIONS_TSCONFIG_PATH}`,
      ]);
};

const testExtensions = (): number => {
  const testFiles = hasExtensions() ? listFilesRecursively(EXTENSIONS_DIRECTORY).filter(isTestFile) : [];

  if (testFiles.length === 0) {
    process.stdout.write('No private extension tests to run.\n');
    return 0;
  }

  return runNode(['--require', TS_NODE_REGISTER, '--test', ...testFiles]);
};

const hasExtensions = (): boolean => discoverExtensions().length > 0;

const isTestFile = (path: string): boolean => path.endsWith(TEST_FILE_SUFFIX);

const listFilesRecursively = (directory: string): readonly string[] =>
  existsSync(directory)
    ? readdirSync(directory)
        .filter((name) => name !== 'node_modules' && !name.startsWith('.'))
        .map((name) => join(directory, name))
        .flatMap((path) => (statSync(path).isDirectory() ? listFilesRecursively(path) : [path]))
    : [];

// pnpm forwards a leading "--" verbatim; scripts expect their own flags first.
const withoutSeparator = (commandArguments: readonly string[]): readonly string[] =>
  commandArguments[0] === '--' ? commandArguments.slice(1) : commandArguments;

const runNode = (nodeArguments: readonly string[]): number =>
  toExitCode(spawnSync(process.execPath, [...nodeArguments], { cwd: REPOSITORY_ROOT, stdio: 'inherit' }));

const runBinary = (binary: string, binaryArguments: readonly string[]): number =>
  toExitCode(
    spawnSync(join(REPOSITORY_ROOT, 'node_modules/.bin', binary), [...binaryArguments], {
      cwd: REPOSITORY_ROOT,
      stdio: 'inherit',
    }),
  );

const toExitCode = (result: { readonly status: number | null; readonly error?: Error }): number => {
  if (result.error !== undefined) {
    throw result.error;
  }

  return result.status ?? 1;
};

const exitWith = (status: number): void => {
  process.exitCode = status;
};

try {
  main();
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
