import { execFileSync } from 'child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs';
import { dirname, join, relative, resolve } from 'path';

import { Resvg } from '@resvg/resvg-js';

import { REPOSITORY_ROOT } from '../config/repository-paths';

import {
  CLAUDE_ONLY_PACKAGE_PATHS,
  MAX_PLUGIN_FILE_BYTES,
  MIN_README_WORDS,
  OPENAI_MCP_SCHEMA_URL,
  PERMANENT_MCP_URL,
  PLUGIN_ICON_SIZE,
  PLUGIN_NAME,
  PLUGIN_SOURCE_PATHS,
} from './constants';
import { PluginSources, readPluginSources } from './manifests';

export interface PluginBuildResult {
  readonly version: string;
  readonly openAiDirectory: string;
  readonly openAiZip: string;
  readonly pluginRepositoryDirectory: string;
  readonly readinessPath: string;
  readonly blockers: readonly string[];
}

const writeJson = (path: string, value: unknown): void => {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

export const buildOpenAiMcpConfig = (url: string): unknown => ({
  $schema: OPENAI_MCP_SCHEMA_URL,
  mcpServers: {
    [PLUGIN_NAME]: {
      type: 'streamable-http',
      url,
      extensions: { 'com.openai': { auth: { type: 'mixed', client: { mode: 'cimd' } } } },
    },
  },
});

export const buildClaudeMcpConfig = (url: string): unknown => ({
  mcpServers: { [PLUGIN_NAME]: { type: 'http', url } },
});

export const renderIconPng = (svgPath: string, size: number): Buffer =>
  new Resvg(readFileSync(svgPath), { fitTo: { mode: 'width', value: size } }).render().asPng();

const listFiles = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory() ? (entry.name === '.git' ? [] : listFiles(path)) : [path];
  });

// Directory rules both stores apply to the package contents.
export const checkPackageDirectory = (directory: string): readonly string[] => {
  const files = listFiles(directory);
  const relativeFiles = files.map((file) => relative(directory, file));
  const readmePath = join(directory, 'README.md');
  const readmeWords = existsSync(readmePath) ? readFileSync(readmePath, 'utf8').split(/\s+/u).filter(Boolean).length : 0;

  return [
    ...files.filter((file) => statSync(file).size > MAX_PLUGIN_FILE_BYTES).map((file) => `${relative(directory, file)} exceeds 256 KiB`),
    ...relativeFiles.filter((file) => file.endsWith('.DS_Store')).map((file) => `${file} must not be packaged`),
    ...relativeFiles.filter((file) => /^(bin|hooks)\//u.test(file)).map((file) => `${file}: no bin/ or hooks/ in a directory package`),
    ...(readmeWords >= MIN_README_WORDS ? [] : [`README.md has ${String(readmeWords)} words; at least ${String(MIN_README_WORDS)} required`]),
  ];
};

// Only files git knows about reach the package: a stray note, backup or
// `.env` next to a skill must never end up in the ZIP or the public mirror.
const listTrackedFiles = (directory: string): readonly string[] =>
  execFileSync('git', ['-C', REPOSITORY_ROOT, 'ls-files', '-z', '--', relative(REPOSITORY_ROOT, directory)], { encoding: 'utf8' })
    .split('\0')
    .filter((entry) => entry.length > 0)
    .map((entry) => resolve(REPOSITORY_ROOT, entry));

export const isClaudeOnlyPath = (relativePath: string): boolean =>
  CLAUDE_ONLY_PACKAGE_PATHS.some((path) => relativePath === path || relativePath.startsWith(`${path}/`));

const copyOpenAiSubset = (source: string, target: string): void => {
  listFiles(source)
    .map((file) => relative(source, file))
    .filter((file) => !isClaudeOnlyPath(file))
    .forEach((file) => {
      mkdirSync(dirname(join(target, file)), { recursive: true });
      copyFileSync(join(source, file), join(target, file));
    });
};

const copySkills = (target: string): void => {
  listTrackedFiles(PLUGIN_SOURCE_PATHS.skills).forEach((file) => {
    const destination = join(target, 'skills', relative(PLUGIN_SOURCE_PATHS.skills, file));

    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(file, destination);
  });
};

const writeIcon = (target: string): void => {
  mkdirSync(join(target, 'assets'), { recursive: true });
  writeFileSync(join(target, 'assets/icon.png'), renderIconPng(PLUGIN_SOURCE_PATHS.iconSvg, PLUGIN_ICON_SIZE));
};

const writeOpenAiLayout = (target: string, sources: PluginSources): void => {
  writeJson(join(target, 'plugin.json'), sources.openAi);
  writeJson(join(target, 'mcp.json'), buildOpenAiMcpConfig(PERMANENT_MCP_URL));
};

// The plugin repository doubles as a one-plugin marketplace, so Claude Code can
// install it straight from GitHub (`/plugin install exomemory --marketplace <owner>/<repo>`).
export const buildClaudeMarketplace = (sources: PluginSources): unknown => ({
  name: PLUGIN_NAME,
  owner: { name: sources.claude.author.name, email: sources.claude.author.email },
  metadata: { description: 'Let your assistant draw on your messages, notes and voice memos, kept on your own computer.' },
  plugins: [{ name: PLUGIN_NAME, source: './', description: sources.claude.description, version: sources.version }],
});

const writeClaudeLayout = (target: string, sources: PluginSources): void => {
  mkdirSync(join(target, '.claude-plugin'), { recursive: true });
  writeJson(join(target, '.claude-plugin/plugin.json'), { ...sources.claude, version: sources.version });
  writeJson(join(target, '.claude-plugin/marketplace.json'), buildClaudeMarketplace(sources));
  writeJson(join(target, '.mcp.json'), buildClaudeMcpConfig(PERMANENT_MCP_URL));
};

const resetDirectory = (directory: string): void => {
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
};

const zipDirectory = (directory: string, zipPath: string): void => {
  rmSync(zipPath, { force: true });
  execFileSync('zip', ['-q', '-r', '-X', zipPath, '.'], { cwd: directory });
};

// Release state the packager cannot verify is tracked by the publisher outside
// git: one blocker per line in this optional file.
const PUBLISHER_BLOCKERS_PATH = resolve(REPOSITORY_ROOT, 'private/plugin-release-blockers.txt');

const readPublisherTrackedBlockers = (): readonly string[] =>
  existsSync(PUBLISHER_BLOCKERS_PATH)
    ? readFileSync(PUBLISHER_BLOCKERS_PATH, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
    : [];

const describeBlockers = (sources: PluginSources): readonly string[] => [
  ...(sources.openAi.extensions['com.openai'].review.demo_recording_url === undefined ? ['No demo_recording_url yet.'] : []),
  ...readPublisherTrackedBlockers(),
];

export const buildPluginPackages = (outputDirectory: string): PluginBuildResult => {
  const sources = readPluginSources();
  const openAiDirectory = resolve(outputDirectory, 'openai', PLUGIN_NAME);
  const pluginRepositoryDirectory = resolve(outputDirectory, 'exomemory-plugin');
  const openAiZip = resolve(outputDirectory, `${PLUGIN_NAME}-openai-${sources.version}.zip`);
  const readinessPath = resolve(outputDirectory, 'readiness.json');

  resetDirectory(pluginRepositoryDirectory);
  writeOpenAiLayout(pluginRepositoryDirectory, sources);
  writeClaudeLayout(pluginRepositoryDirectory, sources);
  copySkills(pluginRepositoryDirectory);
  writeIcon(pluginRepositoryDirectory);
  writeFileSync(join(pluginRepositoryDirectory, 'README.md'), readFileSync(PLUGIN_SOURCE_PATHS.packageReadme, 'utf8'));
  writeFileSync(join(pluginRepositoryDirectory, 'LICENSE'), readFileSync(PLUGIN_SOURCE_PATHS.license, 'utf8'));

  // The OpenAI package is derived from the repository layout, never built
  // separately, so it cannot drift from what the mirror commits.
  resetDirectory(openAiDirectory);
  copyOpenAiSubset(pluginRepositoryDirectory, openAiDirectory);

  const problems = [openAiDirectory, pluginRepositoryDirectory].flatMap((directory) =>
    checkPackageDirectory(directory).map((problem) => `${relative(outputDirectory, directory)}: ${problem}`),
  );

  if (problems.length > 0) {
    throw new Error(`Plugin package checks failed:\n${problems.join('\n')}`);
  }

  zipDirectory(openAiDirectory, openAiZip);

  const blockers = describeBlockers(sources);

  writeJson(readinessPath, {
    version: sources.version,
    endpoint: PERMANENT_MCP_URL,
    structuralChecks: 'passed',
    positiveCases: sources.openAi.extensions['com.openai'].review.test_cases.positive.length,
    negativeCases: sources.openAi.extensions['com.openai'].review.test_cases.negative.length,
    submissionReady: blockers.length === 0,
    blockers,
  });

  return { version: sources.version, openAiDirectory, openAiZip, pluginRepositoryDirectory, readinessPath, blockers };
};
