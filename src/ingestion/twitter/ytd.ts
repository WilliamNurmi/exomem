import {
  TwitterDatasetPart,
  TwitterManifest,
} from './types';

const THAR_CONFIG_PREFIX = 'window.__THAR_CONFIG';
const YTD_ASSIGNMENT_REGEX =
  /^\s*window\.YTD\.([a-zA-Z0-9_]+)\.part(\d+)\s*=\s*([\s\S]+?)\s*;?\s*$/u;
const THAR_ASSIGNMENT_REGEX =
  /^\s*window\.__THAR_CONFIG\s*=\s*([\s\S]+?)\s*;?\s*$/u;

export const parseTharConfigFile = (
  rawText: string,
  archiveEntryPath: string,
): TwitterManifest => {
  const match = rawText.match(THAR_ASSIGNMENT_REGEX);

  if (match === null) {
    throw new Error(
      `Twitter manifest ${archiveEntryPath} did not match "${THAR_CONFIG_PREFIX} = {...};" format.`,
    );
  }

  const parsed = parseJsonPayload(match[1], archiveEntryPath);
  return validateManifest(parsed, archiveEntryPath);
};

export const parseYtdArrayAssignment = (
  rawText: string,
  archiveEntryPath: string,
  datasetKey: string,
): TwitterDatasetPart<unknown> => {
  const match = rawText.match(YTD_ASSIGNMENT_REGEX);

  if (match === null) {
    throw new Error(
      `Twitter dataset ${archiveEntryPath} did not match "window.YTD.<dataset>.partN = [...]" format.`,
    );
  }

  const [, assignmentDatasetKey, partIndexRaw, payloadRaw] = match;

  if (assignmentDatasetKey.trim().length === 0) {
    throw new Error(`Twitter dataset ${archiveEntryPath} had an empty assignment dataset key.`);
  }

  const partIndex = Number.parseInt(partIndexRaw, 10);

  if (!Number.isInteger(partIndex) || partIndex < 0) {
    throw new Error(
      `Twitter dataset ${archiveEntryPath} had invalid part index "${partIndexRaw}".`,
    );
  }

  const parsed = parseJsonPayload(payloadRaw, archiveEntryPath);

  if (!Array.isArray(parsed)) {
    throw new Error(`Twitter dataset ${archiveEntryPath} must evaluate to an array.`);
  }

  return {
    datasetKey,
    partIndex,
    archiveEntryPath,
    rows: parsed,
  };
};

const parseJsonPayload = (
  rawJson: string,
  archiveEntryPath: string,
): unknown => {
  try {
    return JSON.parse(rawJson) as unknown;
  } catch (error) {
    throw new Error(
      `Unable to parse JSON payload from ${archiveEntryPath}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
};

const validateManifest = (
  value: unknown,
  archiveEntryPath: string,
): TwitterManifest => {
  if (!isPlainObject(value)) {
    throw new Error(`Twitter manifest ${archiveEntryPath} must contain an object.`);
  }

  const userInfo = value.userInfo;
  const archiveInfo = value.archiveInfo;
  const dataTypes = value.dataTypes;

  if (!isPlainObject(userInfo)) {
    throw new Error(`Twitter manifest ${archiveEntryPath} is missing userInfo.`);
  }

  if (!isPlainObject(archiveInfo)) {
    throw new Error(`Twitter manifest ${archiveEntryPath} is missing archiveInfo.`);
  }

  if (!isPlainObject(dataTypes)) {
    throw new Error(`Twitter manifest ${archiveEntryPath} is missing dataTypes.`);
  }

  return {
    userInfo: {
      accountId: requireString(userInfo.accountId, `${archiveEntryPath} userInfo.accountId`),
      userName: requireString(userInfo.userName, `${archiveEntryPath} userInfo.userName`),
      displayName: requireString(
        userInfo.displayName,
        `${archiveEntryPath} userInfo.displayName`,
      ),
    },
    archiveInfo: {
      sizeBytes: requireString(
        archiveInfo.sizeBytes,
        `${archiveEntryPath} archiveInfo.sizeBytes`,
      ),
      generationDate: requireString(
        archiveInfo.generationDate,
        `${archiveEntryPath} archiveInfo.generationDate`,
      ),
      isPartialArchive: requireBoolean(
        archiveInfo.isPartialArchive,
        `${archiveEntryPath} archiveInfo.isPartialArchive`,
      ),
      maxPartSizeBytes: requireString(
        archiveInfo.maxPartSizeBytes,
        `${archiveEntryPath} archiveInfo.maxPartSizeBytes`,
      ),
    },
    dataTypes: Object.entries(dataTypes).reduce<
      Readonly<Partial<Record<string, TwitterManifest['dataTypes'][string]>>>
    >((accumulator, [key, rawDescriptor]) => {
      if (!isPlainObject(rawDescriptor)) {
        throw new Error(
          `Twitter manifest ${archiveEntryPath} dataTypes.${key} must be an object.`,
        );
      }

      const rawFiles = rawDescriptor.files;

      return {
        ...accumulator,
        [key]: {
          files:
            rawFiles === undefined
              ? []
              : readFileDescriptors(
                  rawFiles,
                  `${archiveEntryPath} dataTypes.${key}.files`,
                ),
          mediaDirectory:
            typeof rawDescriptor.mediaDirectory === 'string'
              ? rawDescriptor.mediaDirectory
              : undefined,
        },
      };
    }, {}),
  };
};

const readFileDescriptors = (
  value: unknown,
  context: string,
): readonly {
  readonly fileName: string;
  readonly globalName: string;
  readonly count: number;
}[] => {
  if (!Array.isArray(value)) {
    throw new Error(`${context} must be an array.`);
  }

  return value.map((item, index) => {
    if (!isPlainObject(item)) {
      throw new Error(`${context}[${index}] must be an object.`);
    }

    return {
      fileName: requireString(item.fileName, `${context}[${index}].fileName`),
      globalName: requireString(item.globalName, `${context}[${index}].globalName`),
      count: parseCount(item.count, `${context}[${index}].count`),
    };
  });
};

const parseCount = (value: unknown, context: string): number => {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value;
  }

  if (typeof value !== 'string') {
    throw new Error(`${context} must be a numeric string or integer.`);
  }

  const parsed = Number.parseInt(value, 10);

  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(`${context} had invalid count "${value}".`);
  }

  return parsed;
};

const requireString = (value: unknown, context: string): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${context} must be a non-empty string.`);
  }

  return value;
};

const requireBoolean = (value: unknown, context: string): boolean => {
  if (typeof value !== 'boolean') {
    throw new Error(`${context} must be a boolean.`);
  }

  return value;
};

const isPlainObject = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
