import { execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

import { MessengerArchiveDescriptor } from './types';
import { matchesThreadScope } from './thread-review';

export const MESSAGE_JSON_PATH_REGEX =
  /^your_facebook_activity\/messages\/(inbox|e2ee_cutover|archived_threads|filtered_threads|message_requests|legacy_threads)\/[^/]+\/message_(\d+)\.json$/;

export const discoverMessengerArchive = async (
  sourceDirectoryPath: string,
  metadataArchivePath?: string,
  scope?: ReadonlySet<string> | 'all',
): Promise<MessengerArchiveDescriptor> => {
  const selectedPage = (entry: string) =>
    scope === 'all' || matchesThreadScope(entry.split('/').slice(2, -1).join('/'), scope);
  if (metadataArchivePath !== undefined) {
    const resolvedArchivePath = await resolveArchivePath(
      sourceDirectoryPath,
      metadataArchivePath,
    );

    if (!resolvedArchivePath.endsWith('.zip')) {
      throw new Error(
        `metadataArchivePath must point to a .zip file, got "${metadataArchivePath}".`,
      );
    }

    const entries = await listZipEntries(resolvedArchivePath);
    const messageJsonPaths = entries.filter((entry) =>
      MESSAGE_JSON_PATH_REGEX.test(entry),
    );

    if (messageJsonPaths.length === 0) {
      throw new Error(
        `Archive "${resolvedArchivePath}" did not contain Messenger message JSON files. Expected your_facebook_activity/messages/<conversation category>/<thread>/message_*.json.`,
      );
    }

    validateRootMessengerFiles(entries, resolvedArchivePath);

    return {
      archivePath: resolvedArchivePath,
      entries,
      messageJsonPaths: messageJsonPaths.filter(selectedPage),
    };
  }

  const zipArchivePaths = await listZipArchivePaths(sourceDirectoryPath);

  if (zipArchivePaths.length === 0) {
    throw new Error(
      `No zip archives found under "${sourceDirectoryPath}". Expected Facebook export archives (*.zip).`,
    );
  }

  const descriptors = await Promise.all(
    zipArchivePaths.map(async (archivePath) => {
      const entries = await listZipEntries(archivePath);
      const messageJsonPaths = entries.filter(
        (entry) => MESSAGE_JSON_PATH_REGEX.test(entry) && selectedPage(entry),
      );

      return {
        archivePath,
        entries,
        messageJsonPaths,
      };
    }),
  );

  const messengerCandidates = descriptors.filter(
    (descriptor) => descriptor.messageJsonPaths.length > 0,
  );

  if (messengerCandidates.length !== 1) {
    const candidateList = messengerCandidates
      .map((candidate) => candidate.archivePath)
      .join(', ');

    throw new Error(
      messengerCandidates.length === 0
        ? `No Messenger threads matched the selected filters in "${sourceDirectoryPath}". Expected an archive containing your_facebook_activity/messages/<conversation category>/<thread>/message_*.json files.`
        : `Expected exactly one Messenger metadata archive but found ${messengerCandidates.length}: ${candidateList}. Pass --metadata-archive-path to select one archive.`,
    );
  }

  const archiveDescriptor = messengerCandidates[0];

  validateRootMessengerFiles(archiveDescriptor.entries, archiveDescriptor.archivePath);

  return archiveDescriptor;
};

export const listZipEntries = async (
  archivePath: string,
): Promise<readonly string[]> => {
  const { stdout } = await execFileAsync('unzip', ['-Z1', archivePath], {
    maxBuffer: 1024 * 1024 * 64,
  });

  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
};

export const readZipTextFile = async (
  archivePath: string,
  archiveEntryPath: string,
): Promise<string> => {
  const { stdout } = await execFileAsync('unzip', ['-p', archivePath, archiveEntryPath], {
    maxBuffer: 1024 * 1024 * 64,
    encoding: 'utf-8',
  });

  return stdout;
};

const execFileAsync = promisify(execFile);

const REQUIRED_ROOT_FILES = [
  'your_facebook_activity/messages/messaging_settings.json',
  'your_facebook_activity/messages/your_chat_settings_on_web.json',
  'your_facebook_activity/messages/information_about_your_devices.json',
  'your_facebook_activity/messages/secret_conversations.json',
] as const;

const listZipArchivePaths = async (
  sourceDirectoryPath: string,
): Promise<readonly string[]> => {
  const fileNames = await readdir(sourceDirectoryPath);

  return fileNames
    .filter((fileName) => fileName.endsWith('.zip'))
    .map((fileName) => join(sourceDirectoryPath, fileName))
    .sort((a, b) => a.localeCompare(b));
};

const resolveArchivePath = async (
  sourceDirectoryPath: string,
  archivePath: string,
): Promise<string> => {
  if (isAbsolute(archivePath)) {
    await ensureFileExists(archivePath);

    return archivePath;
  }

  const candidates = [archivePath, join(sourceDirectoryPath, archivePath)];

  const resolved = (
    await Promise.all(
      candidates.map(async (candidate) => {
        try {
          await ensureFileExists(candidate);

          return candidate;
        } catch {
          return null;
        }
      }),
    )
  ).find((candidate): candidate is string => candidate !== null);

  if (resolved !== undefined) {
    return resolved;
  }

  throw new Error(
    `Could not resolve metadataArchivePath "${archivePath}" relative to current directory or "${sourceDirectoryPath}".`,
  );
};

const ensureFileExists = async (path: string): Promise<void> => {
  const stats = await stat(path);

  if (!stats.isFile()) {
    throw new Error(`Expected a file at "${path}".`);
  }
};

const validateRootMessengerFiles = (
  entries: readonly string[],
  archivePath: string,
): void => {
  const entrySet = new Set(entries);
  const missingRootFiles = REQUIRED_ROOT_FILES.filter(
    (rootFilePath) => !entrySet.has(rootFilePath),
  );

  if (missingRootFiles.length > 0) {
    throw new Error(
      `Messenger archive "${archivePath}" is missing required root files: ${missingRootFiles.join(', ')}`,
    );
  }
};
