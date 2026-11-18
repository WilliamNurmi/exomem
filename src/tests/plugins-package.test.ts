import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after, before, test } from 'node:test';

import { EXOMEM_TOOL_CONTRACT } from '../mcp/contract';
import { buildPluginPackages, checkPackageDirectory, isClaudeOnlyPath, PluginBuildResult } from '../plugins/build';
import { PERMANENT_MCP_URL, PLUGIN_SOURCE_PATHS } from '../plugins/constants';
import { openAiManifestSchema, readPluginSources } from '../plugins/manifests';
import { archiveOpenAiPackage, mirrorPluginRepository, MirrorResult, mirrorTagFor } from '../plugins/mirror';

// mutating: one package build shared by the tests in this file.
const mutatingState: { workspace?: string; build?: PluginBuildResult } = {};

const build = (): PluginBuildResult => {
  if (mutatingState.build === undefined) {
    throw new Error('Plugins were not built.');
  }

  return mutatingState.build;
};

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8')) as unknown;

const listRelativeFiles = (directory: string, root = directory): readonly string[] =>
  readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? listRelativeFiles(join(directory, entry.name), root) : [relative(root, join(directory, entry.name))]))
    .sort();

const listZipFiles = (zipPath: string): readonly string[] =>
  execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' })
    .split('\n')
    .filter((entry) => entry.length > 0 && !entry.endsWith('/'))
    .sort();

before(() => {
  mutatingState.workspace = mkdtempSync(join(tmpdir(), 'exomemory-plugins-'));
  mutatingState.build = buildPluginPackages(join(mutatingState.workspace, 'output'));
});

after(() => {
  if (mutatingState.workspace !== undefined) {
    rmSync(mutatingState.workspace, { recursive: true, force: true });
  }
});

void test('both layouts point at the permanent endpoint with the right transport and auth', () => {
  const openAiMcp = readJson(join(build().openAiDirectory, 'mcp.json')) as {
    readonly mcpServers: { readonly exomemory: { readonly type: string; readonly url: string; readonly extensions: unknown } };
  };
  const claudeMcp = readJson(join(build().pluginRepositoryDirectory, '.mcp.json')) as {
    readonly mcpServers: Readonly<Record<string, { readonly type: string; readonly url: string }>>;
  };

  assert.equal(openAiMcp.mcpServers.exomemory.url, PERMANENT_MCP_URL);
  assert.equal(openAiMcp.mcpServers.exomemory.type, 'streamable-http');
  assert.deepEqual(openAiMcp.mcpServers.exomemory.extensions, { 'com.openai': { auth: { type: 'mixed', client: { mode: 'cimd' } } } });
  assert.deepEqual(Object.keys(claudeMcp.mcpServers), ['exomemory'], 'exactly one MCP server');
  assert.deepEqual(claudeMcp.mcpServers.exomemory, { type: 'http', url: PERMANENT_MCP_URL });
});

void test('the packages carry both skills, the icon, and the single plugin version', () => {
  const sources = readPluginSources();
  const claudeManifest = readJson(join(build().pluginRepositoryDirectory, '.claude-plugin/plugin.json')) as { readonly version: string };

  assert.equal(claudeManifest.version, sources.version);
  ['skills/exomemory/SKILL.md', 'skills/exomemory/agents/openai.yaml', 'skills/setup/SKILL.md', 'assets/icon.png', 'README.md'].forEach((file) => {
    assert.ok(existsSync(join(build().openAiDirectory, file)), `openai/${file}`);
    assert.ok(existsSync(join(build().pluginRepositoryDirectory, file)), `exomemory-plugin/${file}`);
  });
  assert.ok(existsSync(join(build().pluginRepositoryDirectory, 'LICENSE')));
  assert.ok(existsSync(build().openAiZip));
  assert.equal(readFileSync(join(build().openAiDirectory, 'assets/icon.png')).subarray(1, 4).toString('ascii'), 'PNG');
  assert.deepEqual(checkPackageDirectory(build().pluginRepositoryDirectory), []);
});

void test('the OpenAI package is the plugin repository layout minus the Claude-only files', () => {
  const repositoryFiles = listRelativeFiles(build().pluginRepositoryDirectory);
  const expected = repositoryFiles.filter((file) => !isClaudeOnlyPath(file));

  assert.deepEqual(listRelativeFiles(build().openAiDirectory), expected);
  assert.deepEqual(listZipFiles(build().openAiZip), expected);
  assert.deepEqual(
    repositoryFiles.filter(isClaudeOnlyPath),
    ['.claude-plugin/marketplace.json', '.claude-plugin/plugin.json', '.mcp.json', 'LICENSE'],
    'exactly the Claude-only files are left out',
  );
  expected.forEach((file) => {
    assert.ok(
      readFileSync(join(build().openAiDirectory, file)).equals(readFileSync(join(build().pluginRepositoryDirectory, file))),
      `${file} is byte-identical in both layouts`,
    );
  });
});

void test('review cases use real tool names and the onboarding skill exists', () => {
  const manifest = openAiManifestSchema.parse(readJson(PLUGIN_SOURCE_PATHS.openAiManifest));
  const toolNames = new Set<string>(EXOMEM_TOOL_CONTRACT.map((entry) => entry.name));
  const triggered = [...manifest.extensions['com.openai'].review.test_cases.positive, ...manifest.extensions['com.openai'].review.test_cases.negative]
    .flatMap((testCase) => (testCase.tools_triggered ?? '').split(/,\s*/u))
    .filter((name) => name.length > 0);

  assert.ok(triggered.every((name) => toolNames.has(name)), triggered.join(', '));
  assert.ok(existsSync(join(build().openAiDirectory, manifest.extensions['com.openai'].onboardingSkill)));
  assert.throws(
    () => openAiManifestSchema.parse({ ...manifest, extensions: { 'com.openai': { ...manifest.extensions['com.openai'], interface: { ...manifest.extensions['com.openai'].interface, shortDescription: 'x'.repeat(31) } } } }),
    /shortDescription/u,
  );
});

void test('skills stay within directory policy wording', () => {
  const skillText = ['exomemory', 'setup'].map((name) => readFileSync(join(PLUGIN_SOURCE_PATHS.skills, name, 'SKILL.md'), 'utf8')).join('\n');

  assert.doesNotMatch(skillText, /\b(price|pricing|subscription|free trial|discount)\b/iu, 'no pricing words');
  assert.doesNotMatch(skillText, /instead of (your|the host's|ChatGPT's|Claude's) memory/iu, 'no steering away from host memory');
  assert.match(skillText, /never ask for, type or store passwords/iu);
  assert.match(skillText, /only after the user says yes/iu, 'automation is offered, never assumed');
});

void test('mirroring commits a new version once, keeps ignored files, and refuses changed content without a version bump', () => {
  const workspace = mutatingState.workspace ?? '';
  const mirror = join(workspace, 'mirror');
  const runGit = (args: readonly string[]): string => execFileSync('git', ['-C', mirror, ...args], { encoding: 'utf8' }).trim();
  const mirrorPackage = (): MirrorResult => mirrorPluginRepository({ packageDirectory: build().pluginRepositoryDirectory, mirrorDirectory: mirror });

  try {
    execFileSync('git', ['init', '--quiet', mirror]);
    runGit(['config', 'user.name', 'Test']);
    runGit(['config', 'user.email', 'test@example.com']);

    const first = mirrorPackage();
    assert.equal(first.kind, 'committed');
    assert.match(readFileSync(join(mirror, 'README.md'), 'utf8'), /^# Exomemory plugin/u);
    assert.equal(runGit(['log', '-1', '--format=%s']), `Exomem plugin ${build().version}`);
    assert.equal(first.tag, mirrorTagFor(build().version));
    assert.equal(runGit(['describe', '--tags', '--exact-match', 'HEAD']), first.tag, 'the mirror commit carries the version tag');

    const archived = archiveOpenAiPackage({ mirrorDirectory: mirror, tag: first.tag, zipPath: join(workspace, 'from-tag.zip') });
    assert.deepEqual(listZipFiles(archived), listZipFiles(build().openAiZip), 'the ZIP from the tag lists the same files as the package ZIP');

    writeFileSync(join(mirror, '.git/info/exclude'), 'local-secret.txt\n');
    writeFileSync(join(mirror, 'local-secret.txt'), 'kept\n');
    const second = mirrorPackage();
    assert.equal(second.kind, 'unchanged');
    assert.equal(second.tag, first.tag);
    assert.ok(existsSync(join(mirror, 'local-secret.txt')), 'ignored files survive a mirror');

    writeFileSync(join(build().pluginRepositoryDirectory, 'EXTRA.md'), 'changed\n');
    assert.throws(mirrorPackage, /Bump "version"/u);
    assert.equal(runGit(['status', '--porcelain']), '', 'a refused mirror leaves the checkout clean');
  } finally {
    rmSync(join(build().pluginRepositoryDirectory, 'EXTRA.md'), { force: true });
  }
});

void test('mirroring refuses a repository that is not the plugin mirror', () => {
  const other = join(mutatingState.workspace ?? '', 'other-repo');
  const runGit = (args: readonly string[]): string => execFileSync('git', ['-C', other, ...args], { encoding: 'utf8' }).trim();

  execFileSync('git', ['init', '--quiet', other]);
  runGit(['config', 'user.name', 'Test']);
  runGit(['config', 'user.email', 'test@example.com']);
  writeFileSync(join(other, 'README.md'), 'not the plugin\n');
  runGit(['add', '--all']);
  runGit(['commit', '--quiet', '-m', 'init']);

  assert.throws(
    () => mirrorPluginRepository({ packageDirectory: build().pluginRepositoryDirectory, mirrorDirectory: other }),
    /not the exomemory plugin mirror: its HEAD manifest is missing/u,
  );

  mkdirSync(join(other, '.claude-plugin'));
  writeFileSync(join(other, '.claude-plugin/plugin.json'), '{"name":"other-plugin","version":"1.0.0"}\n');
  runGit(['add', '--all']);
  runGit(['commit', '--quiet', '-m', 'another plugin']);
  assert.throws(
    () => mirrorPluginRepository({ packageDirectory: build().pluginRepositoryDirectory, mirrorDirectory: other }),
    /not the exomemory plugin mirror: its HEAD manifest names "other-plugin"/u,
  );
  assert.equal(readFileSync(join(other, 'README.md'), 'utf8'), 'not the plugin\n', 'nothing was touched');
});

void test('packaging copies only tracked skill files', () => {
  const stray = join(PLUGIN_SOURCE_PATHS.skills, 'exomemory/stray-note.md');

  writeFileSync(stray, 'not for the package\n');
  try {
    const result = buildPluginPackages(join(mutatingState.workspace ?? '', 'output-tracked-only'));

    assert.ok(!existsSync(join(result.pluginRepositoryDirectory, 'skills/exomemory/stray-note.md')), 'untracked files stay out');
    assert.ok(existsSync(join(result.pluginRepositoryDirectory, 'skills/exomemory/SKILL.md')));
  } finally {
    rmSync(stray, { force: true });
  }
});
