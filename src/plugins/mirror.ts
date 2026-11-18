import { execFileSync } from 'child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'fs';
import { dirname, join } from 'path';

import { z } from 'zod';
import { CLAUDE_ONLY_PACKAGE_PATHS, FORMER_PLUGIN_NAMES, MIRROR_TAG_PREFIX } from './constants';

const git = (directory: string, args: readonly string[]): string =>
  execFileSync('git', ['-C', directory, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const hasCommits = (directory: string): boolean => {
  try {
    git(directory, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    return true;
  } catch {
    return false;
  }
};

const manifestSchema = z.object({ name: z.string(), version: z.string() });

const readCommittedManifest = (directory: string): z.infer<typeof manifestSchema> | undefined => {
  try {
    return manifestSchema.parse(JSON.parse(git(directory, ['show', 'HEAD:.claude-plugin/plugin.json'])));
  } catch {
    return undefined;
  }
};

export type MirrorResult =
  | { readonly kind: 'unchanged'; readonly version: string; readonly tag: string }
  | { readonly kind: 'committed'; readonly version: string; readonly commit: string; readonly tag: string };

export const mirrorTagFor = (version: string): string => `${MIRROR_TAG_PREFIX}${version}`;

const tagExists = (directory: string, tag: string): boolean => git(directory, ['tag', '--list', tag]) === tag;

// Every mirrored version is tagged on its commit, so the tag names exactly the
// tree that was uploaded to OpenAI and scanned by Anthropic.
const ensureVersionTag = (directory: string, version: string): string => {
  const tag = mirrorTagFor(version);

  if (tagExists(directory, tag)) {
    if (git(directory, ['rev-parse', `${tag}^{commit}`]) !== git(directory, ['rev-parse', 'HEAD'])) {
      throw new Error(`Tag ${tag} already exists on another commit of the mirror; a released version cannot be re-tagged.`);
    }

    return tag;
  }

  git(directory, ['tag', '-a', tag, '-m', `Exomem plugin ${version}`]);

  return tag;
};

// The uploadable OpenAI ZIP is a git archive of the tagged mirror commit minus
// the Claude-only files, so it can only ever contain what the mirror records.
export const archiveOpenAiPackage = (input: { readonly mirrorDirectory: string; readonly tag: string; readonly zipPath: string }): string => {
  const { mirrorDirectory, tag, zipPath } = input;

  rmSync(zipPath, { force: true });
  mkdirSync(dirname(zipPath), { recursive: true });
  git(mirrorDirectory, ['archive', '--format=zip', '-o', zipPath, tag, '--', '.', ...CLAUDE_ONLY_PACKAGE_PATHS.map((path) => `:(exclude)${path}`)]);

  return zipPath;
};

// Replaces the mirror repository's tracked content with the generated dual-layout
// package and commits it locally. Pushing stays a manual, owner-approved step.
export const mirrorPluginRepository = (input: { readonly packageDirectory: string; readonly mirrorDirectory: string }): MirrorResult => {
  const { packageDirectory, mirrorDirectory } = input;

  if (!existsSync(join(mirrorDirectory, '.git'))) {
    throw new Error(`${mirrorDirectory} is not a git checkout. Clone WilliamNurmi/exomemory-plugin there first.`);
  }

  const packageManifest = manifestSchema.parse(JSON.parse(readFileSync(join(packageDirectory, '.claude-plugin/plugin.json'), 'utf8')));
  const committed = readCommittedManifest(mirrorDirectory);
  const committedVersion = committed?.version;

  // Only an empty clone or a previous mirror of this plugin may be replaced:
  // any other repository would lose its tree and receive the plugin commit.
  if (hasCommits(mirrorDirectory) && committed?.name !== packageManifest.name && !FORMER_PLUGIN_NAMES.includes(committed?.name ?? '')) {
    throw new Error(
      `${mirrorDirectory} is not the ${packageManifest.name} plugin mirror: its HEAD manifest ${committed === undefined ? 'is missing' : `names "${committed.name}"`}. Point --target at a clone of WilliamNurmi/exomemory-plugin.`,
    );
  }

  if (git(mirrorDirectory, ['status', '--porcelain']).length > 0) {
    throw new Error(`${mirrorDirectory} has uncommitted changes; commit or discard them before mirroring.`);
  }

  const version = packageManifest.version;

  // Tracked and untracked content goes; ignored files, which are never part of
  // the package, stay where they are.
  if (committedVersion !== undefined) {
    git(mirrorDirectory, ['rm', '-r', '--quiet', '.']);
  }
  git(mirrorDirectory, ['clean', '-fdq']);
  cpSync(packageDirectory, mirrorDirectory, { recursive: true });
  git(mirrorDirectory, ['add', '--all']);

  if (git(mirrorDirectory, ['status', '--porcelain']).length === 0) {
    return { kind: 'unchanged', version, tag: ensureVersionTag(mirrorDirectory, version) };
  }

  if (committedVersion === version) {
    git(mirrorDirectory, ['reset', '--hard', 'HEAD']);
    throw new Error(`The package changed but its version is still ${version}. Bump "version" in plugins/openai/plugin.json, then mirror again.`);
  }

  git(mirrorDirectory, ['commit', '--quiet', '-m', `Exomem plugin ${version}`]);

  return { kind: 'committed', version, commit: git(mirrorDirectory, ['rev-parse', '--short', 'HEAD']), tag: ensureVersionTag(mirrorDirectory, version) };
};
