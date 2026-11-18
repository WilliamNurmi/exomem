import {
  listZipArchivePaths,
  listZipEntries,
  readZipTextFile,
  resolveArchivePath,
} from '../shared/zip-archive';

import {
  TwitterArchiveDescriptor,
  TwitterLoadedArchive,
  TwitterManifestFileDescriptor,
} from './types';
import {
  parseTharConfigFile,
  parseYtdArrayAssignment,
} from './ytd';

const REQUIRED_ROOT_ENTRIES = [
  'Your archive.html',
  'data/README.txt',
  'data/manifest.js',
] as const;

const REQUIRED_DATASET_KEYS = [
  'account',
  'profile',
  'tweets',
  'noteTweet',
  'like',
  'directMessages',
  'directMessagesGroup',
  'messageEvent',
  'follower',
  'following',
  'block',
  'mute',
  'screenNameChange',
  'verified',
  'phoneNumber',
  'emailAddressChange',
] as const;

export const discoverTwitterArchive = async (
  sourceDirectoryPath: string,
  explicitArchivePath?: string,
): Promise<TwitterArchiveDescriptor> => {
  const archivePath =
    explicitArchivePath === undefined
      ? await discoverSingleTwitterArchive(sourceDirectoryPath)
      : await resolveArchivePath(sourceDirectoryPath, explicitArchivePath);
  const entries = await listZipEntries(archivePath);
  validateRequiredRootEntries(entries, archivePath);
  const manifestRaw = await readZipTextFile(archivePath, 'data/manifest.js');
  const manifest = parseTharConfigFile(manifestRaw, 'data/manifest.js');
  validateRequiredDatasets(manifest, archivePath, entries);

  return {
    archivePath,
    entries,
    manifest,
  };
};

export const loadTwitterArchive = async (
  archive: TwitterArchiveDescriptor,
): Promise<TwitterLoadedArchive> => {
  const loadDataset = async (datasetKey: typeof REQUIRED_DATASET_KEYS[number]) => {
    const descriptor = archive.manifest.dataTypes[datasetKey];

    if (descriptor === undefined) {
      throw new Error(
        `Twitter archive ${archive.archivePath} manifest did not define required dataset "${datasetKey}".`,
      );
    }

    return loadDatasetParts({
      archivePath: archive.archivePath,
      datasetKey,
      files: descriptor.files,
    });
  };

  const [
    account,
    profile,
    tweets,
    noteTweet,
    like,
    directMessages,
    directMessagesGroup,
    messageEvent,
    follower,
    following,
    block,
    mute,
    screenNameChange,
    verified,
    phoneNumber,
    emailAddressChange,
  ] = await Promise.all([
    loadDataset('account'),
    loadDataset('profile'),
    loadDataset('tweets'),
    loadDataset('noteTweet'),
    loadDataset('like'),
    loadDataset('directMessages'),
    loadDataset('directMessagesGroup'),
    loadDataset('messageEvent'),
    loadDataset('follower'),
    loadDataset('following'),
    loadDataset('block'),
    loadDataset('mute'),
    loadDataset('screenNameChange'),
    loadDataset('verified'),
    loadDataset('phoneNumber'),
    loadDataset('emailAddressChange'),
  ]);

  return {
    archivePath: archive.archivePath,
    entries: archive.entries,
    manifest: archive.manifest,
    datasets: {
      account,
      profile,
      tweets,
      noteTweet,
      like,
      directMessages,
      directMessagesGroup,
      messageEvent,
      follower,
      following,
      block,
      mute,
      screenNameChange,
      verified,
      phoneNumber,
      emailAddressChange,
    },
  };
};

const discoverSingleTwitterArchive = async (
  sourceDirectoryPath: string,
): Promise<string> => {
  const archivePaths = await listZipArchivePaths(sourceDirectoryPath);

  if (archivePaths.length === 0) {
    throw new Error(
      `No zip archives found under "${sourceDirectoryPath}". Expected an official Twitter/X archive ZIP.`,
    );
  }

  const descriptors = await Promise.all(
    archivePaths.map(async (archivePath) => {
      const entries = await listZipEntries(archivePath);
      const hasManifest = entries.includes('data/manifest.js');

      if (!hasManifest) {
        return null;
      }

      try {
        const manifestRaw = await readZipTextFile(archivePath, 'data/manifest.js');
        const manifest = parseTharConfigFile(manifestRaw, 'data/manifest.js');
        const hasTweets = manifest.dataTypes.tweets !== undefined;
        const hasAccount = manifest.dataTypes.account !== undefined;

        return hasTweets && hasAccount ? archivePath : null;
      } catch {
        return null;
      }
    }),
  );

  const candidates = descriptors.filter(
    (archivePath): archivePath is string => archivePath !== null,
  );

  if (candidates.length !== 1) {
    throw new Error(
      candidates.length === 0
        ? `Could not find a Twitter/X archive ZIP in "${sourceDirectoryPath}". Expected an archive containing data/manifest.js plus account/tweets datasets.`
        : `Expected exactly one Twitter/X archive ZIP in "${sourceDirectoryPath}" but found ${candidates.length}: ${candidates.join(', ')}. Pass --archive-path to choose one.`,
    );
  }

  return candidates[0];
};

const validateRequiredRootEntries = (
  entries: readonly string[],
  archivePath: string,
): void => {
  const entrySet = new Set(entries);
  const missingEntries = REQUIRED_ROOT_ENTRIES.filter(
    (entry) => !entrySet.has(entry),
  );

  if (missingEntries.length > 0) {
    throw new Error(
      `Twitter archive "${archivePath}" is missing required root entries: ${missingEntries.join(', ')}`,
    );
  }
};

const validateRequiredDatasets = (
  manifest: TwitterArchiveDescriptor['manifest'],
  archivePath: string,
  entries: readonly string[],
): void => {
  const entrySet = new Set(entries);
  const missingDatasets = REQUIRED_DATASET_KEYS.filter((datasetKey) => {
    const descriptor = manifest.dataTypes[datasetKey];
    return descriptor === undefined || descriptor.files.length === 0;
  });

  if (missingDatasets.length > 0) {
    throw new Error(
      `Twitter archive "${archivePath}" is missing required manifest datasets: ${missingDatasets.join(', ')}`,
    );
  }

  const missingFiles = REQUIRED_DATASET_KEYS.flatMap((datasetKey) => {
    const descriptor = manifest.dataTypes[datasetKey];

    if (descriptor === undefined) {
      return [];
    }

    return descriptor.files
      .map((file) => file.fileName)
      .filter((fileName) => !entrySet.has(fileName));
  });

  if (missingFiles.length > 0) {
    throw new Error(
      `Twitter archive "${archivePath}" is missing dataset files declared by manifest: ${missingFiles.join(', ')}`,
    );
  }
};

const loadDatasetParts = async (input: {
  readonly archivePath: string;
  readonly datasetKey: string;
  readonly files: readonly TwitterManifestFileDescriptor[];
}): Promise<readonly ReturnType<typeof parseYtdArrayAssignment>[]> => {
  const loadedParts = await Promise.all(
    input.files.map(async (file) => {
      const rawText = await readZipTextFile(input.archivePath, file.fileName);
      const parsed = parseYtdArrayAssignment(rawText, file.fileName, input.datasetKey);

      validateDatasetGlobalName(file, parsed.datasetKey, parsed.partIndex);

      return parsed;
    }),
  );

  return loadedParts
    .slice()
    .sort(
      (left, right) =>
        left.partIndex - right.partIndex ||
        left.archiveEntryPath.localeCompare(right.archiveEntryPath),
    );
};

const validateDatasetGlobalName = (
  file: TwitterManifestFileDescriptor,
  datasetKey: string,
  partIndex: number,
): void => {
  const expectedSuffix = `part${partIndex}`;

  if (!file.globalName.endsWith(expectedSuffix)) {
    throw new Error(
      `Twitter manifest entry ${file.fileName} had globalName "${file.globalName}" which did not match parsed part index ${partIndex}.`,
    );
  }

  if (file.globalName.trim().length === 0 || datasetKey.trim().length === 0) {
    throw new Error(`Twitter manifest entry ${file.fileName} had an invalid globalName.`);
  }
};
