import { execFileSync } from 'child_process';
import { relative } from 'path';

import { REPOSITORY_ROOT } from '../config/repository-paths';
import { buildPluginPackages, PluginBuildResult } from '../plugins/build';
import { DEFAULT_PLUGIN_MIRROR_DIRECTORY, DEFAULT_PLUGIN_OUTPUT_DIRECTORY } from '../plugins/constants';
import { archiveOpenAiPackage, mirrorPluginRepository } from '../plugins/mirror';

const USAGE = [
  'Usage:',
  '  pnpm plugins:package                 build output/plugins (OpenAI ZIP, dual-layout plugin repo, readiness.json)',
  '  pnpm plugins:validate                package, then run `claude plugin validate` on the plugin repo layout',
  '  pnpm plugins:mirror [--target <dir>]  package, commit into ../exomemory-plugin, tag v<version>, rebuild the OpenAI ZIP from that tag (never pushes)',
].join('\n');

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const display = (path: string): string => relative(REPOSITORY_ROOT, path) || path;

const packagePlugins = (): PluginBuildResult => {
  const result = buildPluginPackages(DEFAULT_PLUGIN_OUTPUT_DIRECTORY);

  print(`Exomem plugin ${result.version}`);
  print(`  OpenAI package: ${display(result.openAiDirectory)} (${display(result.openAiZip)})`);
  print(`  Plugin repository layout: ${display(result.pluginRepositoryDirectory)}`);
  print(`  Readiness: ${display(result.readinessPath)} (not submission-ready)`);
  result.blockers.forEach((blocker) => {
    print(`  - ${blocker}`);
  });

  return result;
};

const validatePlugins = (): void => {
  const result = packagePlugins();

  try {
    execFileSync('claude', ['plugin', 'validate', result.pluginRepositoryDirectory], { stdio: 'inherit' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error('The `claude` CLI is not on PATH; install Claude Code to run `claude plugin validate`.');
    }

    throw new Error('`claude plugin validate` reported problems (see above).');
  }
};

const readTarget = (args: readonly string[]): string => {
  const index = args.indexOf('--target');
  const value = index === -1 ? undefined : args[index + 1];

  if (index !== -1 && value === undefined) {
    throw new Error('--target needs a directory.');
  }

  return value ?? DEFAULT_PLUGIN_MIRROR_DIRECTORY;
};

const mirrorPlugins = (args: readonly string[]): void => {
  const result = packagePlugins();
  const mirrorDirectory = readTarget(args);
  const mirrored = mirrorPluginRepository({ packageDirectory: result.pluginRepositoryDirectory, mirrorDirectory });
  const zipPath = archiveOpenAiPackage({ mirrorDirectory, tag: mirrored.tag, zipPath: result.openAiZip });

  print(
    mirrored.kind === 'unchanged'
      ? `Mirror already matches plugin ${mirrored.version} (tag ${mirrored.tag}).`
      : `Committed plugin ${mirrored.version} in the mirror (${mirrored.commit}, tag ${mirrored.tag}). Review it, then push the branch and the tag when the owner approves.`,
  );
  print(`  OpenAI ZIP rebuilt from tag ${mirrored.tag}: ${display(zipPath)} (upload this one)`);
};

const main = (): void => {
  const [command, ...rest] = process.argv.slice(2);

  switch (command) {
    case 'package':
      packagePlugins();
      return;
    case 'validate':
      validatePlugins();
      return;
    case 'mirror':
      mirrorPlugins(rest);
      return;
    default:
      print(USAGE);
      process.exitCode = process.argv.length <= 2 || command === 'help' ? 0 : 1;
  }
};

try {
  main();
} catch (error: unknown) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
