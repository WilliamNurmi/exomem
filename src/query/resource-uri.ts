import { AssetVariant, RecordVersionSelector, TextViewKey } from './types';

const RECORD_RESOURCE_SCHEME = 'exomem:';
const RECORD_RESOURCE_HOST = 'record';
const ASSET_RESOURCE_HOST = 'asset';

export const ASSET_VARIANTS: readonly AssetVariant[] = ['original', 'thumbnail'];
export const DEFAULT_ASSET_VARIANT: AssetVariant = 'original';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export interface ParsedRecordResourceUri {
  readonly recordId: string;
  readonly view: TextViewKey;
  readonly version: RecordVersionSelector;
}

export interface ParsedAssetResourceUri {
  readonly assetId: string;
  readonly variant: AssetVariant;
}

export const formatRecordResourceUri = (input: {
  readonly recordId: string;
  readonly view?: TextViewKey;
  readonly version?: RecordVersionSelector;
}): string => {
  assertUuid(input.recordId, 'recordId');

  const url = new URL(`${RECORD_RESOURCE_SCHEME}//${RECORD_RESOURCE_HOST}/${input.recordId}`);
  url.searchParams.set('view', input.view ?? 'agent');
  url.searchParams.set('version', String(input.version ?? 'current'));

  return url.toString();
};

export const parseRecordResourceUri = (uri: string): ParsedRecordResourceUri => {
  const url = new URL(uri);

  if (url.protocol !== RECORD_RESOURCE_SCHEME) {
    throw new Error(
      `Invalid record resource URI protocol "${url.protocol}". Expected "${RECORD_RESOURCE_SCHEME}".`,
    );
  }

  if (url.hostname !== RECORD_RESOURCE_HOST) {
    throw new Error(
      `Invalid record resource host "${url.hostname}". Expected "${RECORD_RESOURCE_HOST}".`,
    );
  }

  const pathParts = url.pathname
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (pathParts.length !== 1) {
    throw new Error(
      `Invalid record resource URI path "${url.pathname}". Expected "/<recordId>".`,
    );
  }

  const recordId = pathParts[0];
  assertUuid(recordId, 'recordId');

  const viewRaw = url.searchParams.get('view') ?? 'agent';
  const view = parseTextView(viewRaw);

  const versionRaw = url.searchParams.get('version') ?? 'current';
  const version = parseVersion(versionRaw);

  return {
    recordId,
    view,
    version,
  };
};

// exomem://asset/{assetId}?variant=original|thumbnail addresses the bytes of a
// media asset; hosts never see storage paths, only these URIs.
export const formatAssetResourceUri = (input: {
  readonly assetId: string;
  readonly variant?: AssetVariant;
}): string => {
  assertUuid(input.assetId, 'assetId');

  const url = new URL(`${RECORD_RESOURCE_SCHEME}//${ASSET_RESOURCE_HOST}/${input.assetId}`);
  url.searchParams.set('variant', input.variant ?? DEFAULT_ASSET_VARIANT);

  return url.toString();
};

export const parseAssetResourceUri = (uri: string): ParsedAssetResourceUri => {
  const url = new URL(uri);

  if (url.protocol !== RECORD_RESOURCE_SCHEME) {
    throw new Error(
      `Invalid asset resource URI protocol "${url.protocol}". Expected "${RECORD_RESOURCE_SCHEME}".`,
    );
  }

  if (url.hostname !== ASSET_RESOURCE_HOST) {
    throw new Error(
      `Invalid asset resource host "${url.hostname}". Expected "${ASSET_RESOURCE_HOST}".`,
    );
  }

  const pathParts = url.pathname
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (pathParts.length !== 1) {
    throw new Error(
      `Invalid asset resource URI path "${url.pathname}". Expected "/<assetId>".`,
    );
  }

  const assetId = pathParts[0];
  assertUuid(assetId, 'assetId');

  return {
    assetId,
    variant: parseAssetVariant(url.searchParams.get('variant') ?? DEFAULT_ASSET_VARIANT),
  };
};

const parseAssetVariant = (value: string): AssetVariant => {
  const variant = ASSET_VARIANTS.find((candidate) => candidate === value);

  if (variant === undefined) {
    throw new Error(
      `Invalid asset resource variant "${value}". Expected ${ASSET_VARIANTS.join('|')}.`,
    );
  }

  return variant;
};

const parseTextView = (value: string): TextViewKey => {
  if (value === 'canonical' || value === 'rendered' || value === 'agent') {
    return value;
  }

  throw new Error(
    `Invalid record resource view "${value}". Expected canonical|rendered|agent.`,
  );
};

const parseVersion = (value: string): RecordVersionSelector => {
  if (value === 'current') {
    return value;
  }

  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(
      `Invalid record resource version "${value}". Expected "current" or positive integer.`,
    );
  }

  return parsed;
};

const assertUuid = (value: string, field: string): void => {
  if (!UUID_REGEX.test(value)) {
    throw new Error(`${field} must be a valid UUID, got "${value}".`);
  }
};
