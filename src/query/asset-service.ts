import { ContentModality, PrismaClient } from '@prisma/client';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import sharp from 'sharp';

import { readZipBinaryFile } from '../ingestion/shared/zip-archive';

import { formatAssetResourceUri } from './resource-uri';
import { activeMediaAssetWhere } from './soft-delete';
import { normalizeNullableString } from './summary';
import { AssetVariant, ReadAssetRequest, ReadAssetResponse, RecordAssetSummary } from './types';
import { isRecordExcluded } from './visibility-exclusions';

// Originals travel base64-encoded inside one JSON-RPC answer, and the exomem.io
// link carries at most 4 MiB per answer (LINK_LIMITS.maxResponseBodyBytes), so
// 3,000,000 raw bytes is the largest original any channel serves. Thumbnails
// are always far below it.
export const MAX_ASSET_READ_BYTES = 3_000_000;
export const THUMBNAIL_MAX_EDGE_PX = 512;
export const THUMBNAIL_MIME_TYPE = 'image/jpeg';
const THUMBNAIL_JPEG_QUALITY = 80;
const ZIP_STORAGE_PREFIX = 'zip://';
const DEFAULT_BINARY_MIME_TYPE = 'application/octet-stream';

export class AssetNotFoundError extends Error {
  constructor(assetId: string) {
    super(`No media asset with id "${assetId}".`);
    this.name = 'AssetNotFoundError';
  }
}

export class AssetNotVisibleError extends Error {
  constructor() {
    super(
      'This asset is not available on this connection: its source or collection is marked local-only on the Exomem device.',
    );
    this.name = 'AssetNotVisibleError';
  }
}

export class AssetTooLargeError extends Error {
  constructor(input: { readonly assetId: string; readonly sizeBytes: number; readonly thumbnailAvailable: boolean }) {
    super(
      `The original of asset ${input.assetId} is ${String(input.sizeBytes)} bytes, above the ${String(MAX_ASSET_READ_BYTES)}-byte limit for a resource read.${
        input.thumbnailAvailable ? ` Read ${formatAssetResourceUri({ assetId: input.assetId, variant: 'thumbnail' })} instead.` : ''
      }`,
    );
    this.name = 'AssetTooLargeError';
  }
}

export class AssetVariantUnavailableError extends Error {
  constructor(input: { readonly assetId: string; readonly variant: AssetVariant; readonly modality: ContentModality }) {
    super(`Asset ${input.assetId} is ${input.modality.toLowerCase()} content and has no ${input.variant} variant.`);
    this.name = 'AssetVariantUnavailableError';
  }
}

export class AssetFileMissingError extends Error {
  constructor(assetId: string, cause: string) {
    super(`The file behind asset ${assetId} could not be read on the Exomem device (${cause}). Re-run the source's ingestion if it moved.`);
    this.name = 'AssetFileMissingError';
  }
}

export interface AssetServiceInput {
  readonly prisma: PrismaClient;
}

interface StoredAsset {
  readonly id: string;
  readonly modality: ContentModality;
  readonly mimeType: string | null;
  readonly storagePath: string;
  readonly fileSizeBytes: number | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly source: { readonly id: string; readonly key: string };
  readonly versionAssets: readonly {
    readonly roleKey: string;
    readonly recordVersion: {
      readonly record: { readonly collectionId: string | null; readonly source: { readonly key: string } };
    };
  }[];
}

export const createAssetService =
  (input: AssetServiceInput) =>
  async (request: ReadAssetRequest): Promise<ReadAssetResponse> => {
    const variant = request.variant ?? 'original';
    const stored = await findStoredAsset(input.prisma, request.assetId);

    if (stored === null) {
      throw new AssetNotFoundError(request.assetId);
    }

    if (!isAssetVisible(stored, request.exclude)) {
      throw new AssetNotVisibleError();
    }

    const summary = summarizeAsset(stored);

    if (variant === 'thumbnail' && !hasThumbnail(stored)) {
      throw new AssetVariantUnavailableError({ assetId: stored.id, variant, modality: stored.modality });
    }

    checkOriginalSize(stored, variant, stored.fileSizeBytes);
    const original = await readStoredBytes(input.prisma, stored, variant);
    checkOriginalSize(stored, variant, original.length);

    return variant === 'thumbnail'
      ? {
          asset: { ...summary, sourceKey: stored.source.key },
          variant,
          mimeType: THUMBNAIL_MIME_TYPE,
          bytes: await renderThumbnail(original),
        }
      : {
          asset: { ...summary, sourceKey: stored.source.key },
          variant,
          mimeType: stored.mimeType ?? DEFAULT_BINARY_MIME_TYPE,
          bytes: original,
        };
  };

const checkOriginalSize = (
  asset: StoredAsset,
  variant: AssetVariant,
  size: number | null
): void => {
  if (variant === 'original' && size !== null && size > MAX_ASSET_READ_BYTES) {
    throw new AssetTooLargeError({
      assetId: asset.id,
      sizeBytes: size,
      thumbnailAvailable: hasThumbnail(asset),
    });
  }
};

export const hasThumbnail = (asset: { readonly modality: ContentModality }): boolean => asset.modality === ContentModality.IMAGE;

export const summarizeAsset = (asset: {
  readonly id: string;
  readonly modality: ContentModality;
  readonly mimeType: string | null;
  readonly fileSizeBytes: number | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly roleKey?: string;
}): RecordAssetSummary => ({
  id: asset.id,
  modality: asset.modality,
  roleKey: asset.roleKey ?? 'asset',
  mimeType: normalizeNullableString(asset.mimeType),
  fileSizeBytes: asset.fileSizeBytes ?? undefined,
  width: asset.width ?? undefined,
  height: asset.height ?? undefined,
  uri: formatAssetResourceUri({ assetId: asset.id }),
  thumbnailUri: hasThumbnail(asset) ? formatAssetResourceUri({ assetId: asset.id, variant: 'thumbnail' }) : undefined,
});

const findStoredAsset = (prisma: PrismaClient, assetId: string): Promise<StoredAsset | null> =>
  prisma.mediaAsset.findFirst({
    where: { id: assetId, ...activeMediaAssetWhere() },
    select: {
      id: true,
      modality: true,
      mimeType: true,
      storagePath: true,
      fileSizeBytes: true,
      width: true,
      height: true,
      source: { select: { id: true, key: true } },
      versionAssets: {
        select: {
          roleKey: true,
          recordVersion: { select: { record: { select: { collectionId: true, source: { select: { key: true } } } } } },
        },
      },
    },
  });

// An asset is visible when its own source is not local-only and at least one
// record that links it is visible (an unreferenced attachment has no linking
// record and ordinarily follows its source alone). Telegram assets are always chat
// attachments, so their collection must be known before serving a filtered request.
const isAssetVisible = (asset: StoredAsset, exclude: ReadAssetRequest['exclude']): boolean => {
  if (isRecordExcluded(exclude, { sourceKey: asset.source.key })) {
    return false;
  }

  const linkedRecords = asset.versionAssets.map((link) => ({
    sourceKey: link.recordVersion.record.source.key,
    collectionId: link.recordVersion.record.collectionId,
  }));

  if (!linkedRecords.length)
    return asset.source.key !== 'telegram' || !exclude?.collectionIds?.length;
  return linkedRecords.some((record) => !isRecordExcluded(exclude, record));
};

// Storage paths are what ingestion recorded: an absolute file path, a
// `zip://<archive>#<entry>` pointer, or a path relative to the source's import
// input (for example the Obsidian vault), which the latest successful import
// batch names.
const readStoredBytes = async (prisma: PrismaClient, asset: StoredAsset, variant: AssetVariant): Promise<Buffer> => {
  try {
    if (asset.storagePath.startsWith(ZIP_STORAGE_PREFIX)) {
      return await readZipMember(asset.storagePath.slice(ZIP_STORAGE_PREFIX.length));
    }

    const absolutePath = isAbsolute(asset.storagePath)
      ? asset.storagePath
      : resolve(await resolveSourceInputRoot(prisma, asset.source.id, asset.source.key), asset.storagePath);
    const fileStat = await stat(absolutePath);

    if (!fileStat.isFile()) {
      throw new Error('not a regular file');
    }

    checkOriginalSize(asset, variant, fileStat.size);
    return await readFile(absolutePath);
  } catch (error) {
    if (error instanceof AssetTooLargeError) throw error;
    throw new AssetFileMissingError(asset.id, error instanceof Error ? error.message : String(error));
  }
};

const readZipMember = (pointer: string): Promise<Buffer> => {
  const separator = pointer.lastIndexOf('#');

  if (separator <= 0 || separator === pointer.length - 1) {
    throw new Error(`malformed zip pointer "${pointer}"`);
  }

  return readZipBinaryFile(pointer.slice(0, separator), pointer.slice(separator + 1));
};

const resolveSourceInputRoot = async (prisma: PrismaClient, sourceId: string, sourceKey: string): Promise<string> => {
  const batch = await prisma.importBatch.findFirst({
    where: { sourceId, status: 'SUCCEEDED' },
    orderBy: { importedAt: 'desc' },
    select: { inputPath: true },
  });

  if (batch === null) {
    throw new Error(`source "${sourceKey}" has no successful import batch naming its input path`);
  }

  return resolve(batch.inputPath);
};

const renderThumbnail = (original: Buffer): Promise<Buffer> =>
  sharp(original)
    .rotate()
    .resize({ width: THUMBNAIL_MAX_EDGE_PX, height: THUMBNAIL_MAX_EDGE_PX, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: THUMBNAIL_JPEG_QUALITY })
    .toBuffer();
