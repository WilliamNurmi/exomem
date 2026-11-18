import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { minimatch } from 'minimatch';

import {
  ObsidianFileStatSnapshot,
  ObsidianVaultAppConfig,
  ObsidianVaultManifest,
  ObsidianManifestFile,
  ObsidianReadAttachmentFile,
  ObsidianReadMarkdownFile,
} from './types';

const DEFAULT_ATTACHMENT_FOLDER_PATH = './Attachments';
const SYSTEM_DIRECTORY_NAMES = ['.git', '.obsidian'] as const;
const SYSTEM_FILE_NAMES = ['.DS_Store'] as const;

export interface DiscoverObsidianVaultInput {
  readonly vaultPath: string;
  readonly includeGlobs: readonly string[];
  readonly excludeGlobs: readonly string[];
  readonly honorObsidianIgnoreFilters: boolean;
  readonly includeAttachments: boolean;
  readonly fileLimit?: number;
}

export const discoverObsidianVault = async (
  input: DiscoverObsidianVaultInput
): Promise<ObsidianVaultManifest> => {
  const vaultPath = resolveVaultPath(input.vaultPath);
  const vaultStat = await stat(vaultPath);

  if (!vaultStat.isDirectory()) {
    throw new Error(`Obsidian vault path is not a directory: ${vaultPath}`);
  }

  const appConfig = await readObsidianAppConfig(vaultPath);
  const ignoreFilters = input.honorObsidianIgnoreFilters ? appConfig.userIgnoreFilters : [];
  const walkResult = await walkVaultFiles({
    vaultPath,
    ignoreFilters: [...ignoreFilters, ...input.excludeGlobs],
    includeGlobs: input.includeGlobs,
    includeAttachments: input.includeAttachments,
  });
  const limitedMarkdownFiles =
    input.fileLimit === undefined
      ? walkResult.markdownFiles
      : walkResult.markdownFiles.slice(0, input.fileLimit);

  return {
    vaultPath,
    vaultName: basename(vaultPath),
    appConfig,
    markdownFiles: limitedMarkdownFiles,
    attachmentFiles: input.includeAttachments ? walkResult.attachmentFiles : [],
    ignoredPathCount: walkResult.ignoredPathCount,
  };
};

export const readMarkdownFileGuarded = async (input: {
  readonly file: ObsidianManifestFile;
  readonly failOnFileChangeDuringRead: boolean;
}): Promise<ObsidianReadMarkdownFile> => {
  const preReadStat = toStatSnapshot(await stat(input.file.absolutePath));
  const rawMarkdown = await readFile(input.file.absolutePath, 'utf8');
  const postReadStat = toStatSnapshot(await stat(input.file.absolutePath));

  if (
    input.failOnFileChangeDuringRead &&
    !statSnapshotsAreReadConsistent(preReadStat, postReadStat)
  ) {
    throw new Error(`Obsidian note changed while being read: ${input.file.relativePath}`);
  }

  return {
    ...input.file,
    rawMarkdown,
    sha256: sha256Buffer(Buffer.from(rawMarkdown, 'utf8')),
    preReadStat,
    postReadStat,
  };
};

export const readAttachmentFileMetadata = async (
  file: ObsidianManifestFile
): Promise<ObsidianReadAttachmentFile> => {
  return {
    ...file,
    sha256: await sha256File(file.absolutePath),
    mimeType: inferMimeType(file.relativePath),
  };
};

export const normalizeVaultRelativePath = (value: string): string => value.split(sep).join('/');

const resolveVaultPath = (vaultPath: string): string => {
  const expanded =
    vaultPath === '~' || vaultPath.startsWith('~/')
      ? join(process.env.HOME ?? '', vaultPath.slice(2))
      : vaultPath;

  return resolve(expanded);
};

const readObsidianAppConfig = async (vaultPath: string): Promise<ObsidianVaultAppConfig> => {
  const appConfigPath = join(vaultPath, '.obsidian', 'app.json');
  const rawConfig = await readFile(appConfigPath, 'utf8').catch((error: unknown) => {
    if (isNodeError(error) && error.code === 'ENOENT') {
      return '{}';
    }

    throw error;
  });
  const parsed = JSON.parse(rawConfig) as unknown;

  if (!isRecord(parsed)) {
    throw new Error(`Invalid Obsidian app config at ${appConfigPath}.`);
  }

  return {
    attachmentFolderPath:
      typeof parsed.attachmentFolderPath === 'string'
        ? parsed.attachmentFolderPath
        : DEFAULT_ATTACHMENT_FOLDER_PATH,
    propertiesInDocument:
      typeof parsed.propertiesInDocument === 'string' ? parsed.propertiesInDocument : undefined,
    userIgnoreFilters: Array.isArray(parsed.userIgnoreFilters)
      ? parsed.userIgnoreFilters.filter((value): value is string => typeof value === 'string')
      : [],
  };
};

const walkVaultFiles = async (input: {
  readonly vaultPath: string;
  readonly ignoreFilters: readonly string[];
  readonly includeGlobs: readonly string[];
  readonly includeAttachments: boolean;
}): Promise<{
  readonly markdownFiles: readonly ObsidianManifestFile[];
  readonly attachmentFiles: readonly ObsidianManifestFile[];
  readonly ignoredPathCount: number;
}> => {
  const rootRealPath = await realpath(input.vaultPath);
  const initial = await walkDirectory({
    vaultPath: input.vaultPath,
    rootRealPath,
    relativeDirectoryPath: '',
    ignoreFilters: input.ignoreFilters,
    includeGlobs: input.includeGlobs,
    includeAttachments: input.includeAttachments,
  });

  return {
    markdownFiles: sortByRelativePath(initial.markdownFiles),
    attachmentFiles: sortByRelativePath(initial.attachmentFiles),
    ignoredPathCount: initial.ignoredPathCount,
  };
};

const walkDirectory = async (input: {
  readonly vaultPath: string;
  readonly rootRealPath: string;
  readonly relativeDirectoryPath: string;
  readonly ignoreFilters: readonly string[];
  readonly includeGlobs: readonly string[];
  readonly includeAttachments: boolean;
}): Promise<{
  readonly markdownFiles: readonly ObsidianManifestFile[];
  readonly attachmentFiles: readonly ObsidianManifestFile[];
  readonly ignoredPathCount: number;
}> => {
  const absoluteDirectoryPath = join(input.vaultPath, input.relativeDirectoryPath);
  const entries = await readdir(absoluteDirectoryPath, { withFileTypes: true });

  return entries.reduce<
    Promise<{
      readonly markdownFiles: readonly ObsidianManifestFile[];
      readonly attachmentFiles: readonly ObsidianManifestFile[];
      readonly ignoredPathCount: number;
    }>
  >(
    async (promise, entry) => {
      const accumulator = await promise;
      const relativePath = normalizeVaultRelativePath(
        join(input.relativeDirectoryPath, entry.name)
      );

      if (shouldIgnoreSystemPath(relativePath, entry.name)) {
        return {
          ...accumulator,
          ignoredPathCount: accumulator.ignoredPathCount + 1,
        };
      }

      if (matchesAnyVaultPattern(relativePath, input.ignoreFilters)) {
        return {
          ...accumulator,
          ignoredPathCount: accumulator.ignoredPathCount + 1,
        };
      }

      const absolutePath = join(input.vaultPath, relativePath);
      const entryLstat = await lstat(absolutePath);

      if (entryLstat.isSymbolicLink()) {
        await assertSymlinkStaysInsideVault(absolutePath, input.rootRealPath);

        return {
          ...accumulator,
          ignoredPathCount: accumulator.ignoredPathCount + 1,
        };
      }

      if (entry.isDirectory()) {
        const child = await walkDirectory({
          ...input,
          relativeDirectoryPath: relativePath,
        });

        return {
          markdownFiles: [...accumulator.markdownFiles, ...child.markdownFiles],
          attachmentFiles: [...accumulator.attachmentFiles, ...child.attachmentFiles],
          ignoredPathCount: accumulator.ignoredPathCount + child.ignoredPathCount,
        };
      }

      if (!entry.isFile()) {
        return {
          ...accumulator,
          ignoredPathCount: accumulator.ignoredPathCount + 1,
        };
      }

      if (!matchesAnyVaultPattern(relativePath, input.includeGlobs)) {
        return {
          ...accumulator,
          ignoredPathCount: accumulator.ignoredPathCount + 1,
        };
      }

      const manifestFile = {
        relativePath,
        absolutePath,
        stat: toStatSnapshot(entryLstat),
      };

      if (relativePath.toLowerCase().endsWith('.md')) {
        return {
          ...accumulator,
          markdownFiles: [...accumulator.markdownFiles, manifestFile],
        };
      }

      return input.includeAttachments
        ? {
            ...accumulator,
            attachmentFiles: [...accumulator.attachmentFiles, manifestFile],
          }
        : {
            ...accumulator,
            ignoredPathCount: accumulator.ignoredPathCount + 1,
          };
    },
    Promise.resolve({
      markdownFiles: [],
      attachmentFiles: [],
      ignoredPathCount: 0,
    })
  );
};

const assertSymlinkStaysInsideVault = async (
  symlinkPath: string,
  rootRealPath: string
): Promise<void> => {
  const targetRealPath = await realpath(symlinkPath);
  const relativeTarget = relative(rootRealPath, targetRealPath);

  if (relativeTarget.startsWith('..') || relativeTarget === '..' || isAbsolute(relativeTarget)) {
    throw new Error(`Refusing to traverse symlink outside Obsidian vault: ${symlinkPath}`);
  }
};

const shouldIgnoreSystemPath = (relativePath: string, entryName: string): boolean =>
  SYSTEM_FILE_NAMES.includes(entryName as (typeof SYSTEM_FILE_NAMES)[number]) ||
  SYSTEM_DIRECTORY_NAMES.some(
    (directoryName) =>
      relativePath === directoryName || relativePath.startsWith(`${directoryName}/`)
  );

const matchesAnyVaultPattern = (relativePath: string, patterns: readonly string[]): boolean =>
  patterns.some((pattern) => matchesVaultPattern(relativePath, normalizeIgnorePattern(pattern)));

const matchesVaultPattern = (relativePath: string, pattern: string): boolean => {
  if (pattern.length === 0) {
    return false;
  }

  if (pattern.endsWith('/')) {
    return relativePath === pattern.slice(0, -1) || relativePath.startsWith(pattern);
  }

  return minimatch(relativePath, pattern, {
    dot: true,
    nocase: false,
    matchBase: !pattern.includes('/'),
  });
};

const normalizeIgnorePattern = (pattern: string): string =>
  pattern.replace(/^\.\//, '').replace(/\\/g, '/').trim();

const sortByRelativePath = (
  files: readonly ObsidianManifestFile[]
): readonly ObsidianManifestFile[] =>
  files.slice().sort((left, right) => left.relativePath.localeCompare(right.relativePath));

const statSnapshotsAreReadConsistent = (
  left: ObsidianFileStatSnapshot,
  right: ObsidianFileStatSnapshot
): boolean =>
  left.sizeBytes === right.sizeBytes &&
  left.mtimeMs === right.mtimeMs &&
  left.ctimeMs === right.ctimeMs &&
  left.mode === right.mode;

const toStatSnapshot = (value: {
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  readonly mode: number;
}): ObsidianFileStatSnapshot => ({
  sizeBytes: value.size,
  mtimeMs: value.mtimeMs,
  ctimeMs: value.ctimeMs,
  mode: value.mode,
});

const sha256Buffer = (value: Buffer): string => createHash('sha256').update(value).digest('hex');

const sha256File = async (filePath: string): Promise<string> => {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath);

  stream.on('data', (chunk) => {
    hash.update(chunk);
  });
  await finished(stream);

  return hash.digest('hex');
};

const inferMimeType = (relativePath: string): string | null => {
  const extension = extname(relativePath).toLowerCase();
  const byExtension: Readonly<Record<string, string | undefined>> = {
    '.avif': 'image/avif',
    '.gif': 'image/gif',
    '.jpeg': 'image/jpeg',
    '.jpg': 'image/jpeg',
    '.m4a': 'audio/mp4',
    '.mp3': 'audio/mpeg',
    '.pdf': 'application/pdf',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.wav': 'audio/wav',
    '.webp': 'image/webp',
  };

  return byExtension[extension] ?? null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isNodeError = (error: unknown): error is NodeJS.ErrnoException =>
  error instanceof Error && 'code' in error;
