import { ContentModality, PrismaClient } from '@prisma/client';
import { execFile } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { promisify } from 'node:util';
import sharp from 'sharp';

import {
  AssetNotFoundError,
  AssetNotVisibleError,
  AssetTooLargeError,
  AssetVariantUnavailableError,
  createAssetService,
  MAX_ASSET_READ_BYTES,
  THUMBNAIL_MAX_EDGE_PX,
} from '../query/asset-service';

const execFileAsync = promisify(execFile);
const ASSET_ID = '66666666-6666-4666-8666-666666666666';
const SOURCE_ID = 'a1111111-1111-4111-8111-111111111111';
const COLLECTION_ID = 'b1111111-1111-4111-8111-111111111111';

interface StoredAssetStub {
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
    readonly recordVersion: { readonly record: { readonly collectionId: string | null; readonly source: { readonly key: string } } };
  }[];
}

// mutating: one scratch directory with a large PNG, an audio stand-in and a zip
// archive, shared by every test in this file.
const scratch: { directory: string; pngBytes: Buffer } = { directory: '', pngBytes: Buffer.alloc(0) };

before(async () => {
  scratch.directory = mkdtempSync(join(tmpdir(), 'exomem-asset-service-'));
  scratch.pngBytes = await sharp({ create: { width: 1600, height: 900, channels: 3, background: '#3b6ea5' } })
    .png()
    .toBuffer();
  mkdirSync(join(scratch.directory, 'vault', 'Attachments'), { recursive: true });
  writeFileSync(join(scratch.directory, 'vault', 'Attachments', 'photo.png'), scratch.pngBytes);
  writeFileSync(join(scratch.directory, 'memo.m4a'), Buffer.from('not really audio'));
  writeFileSync(join(scratch.directory, 'inside.png'), scratch.pngBytes);
  await execFileAsync('zip', ['-qj', join(scratch.directory, 'media.zip'), join(scratch.directory, 'inside.png')]);
});

after(() => {
  rmSync(scratch.directory, { recursive: true, force: true });
});

const imageAsset = (overrides: Partial<StoredAssetStub> = {}): StoredAssetStub => ({
  id: ASSET_ID,
  modality: ContentModality.IMAGE,
  mimeType: 'image/png',
  storagePath: 'Attachments/photo.png',
  fileSizeBytes: null,
  width: null,
  height: null,
  source: { id: SOURCE_ID, key: 'obsidian' },
  versionAssets: [{ roleKey: 'referenced_asset', recordVersion: { record: { collectionId: COLLECTION_ID, source: { key: 'obsidian' } } } }],
  ...overrides,
});

const createPrismaStub = (asset: StoredAssetStub | null, inputPath?: string): PrismaClient =>
  ({
    mediaAsset: {
      findFirst: (args: { readonly where: { readonly id: string } }) => Promise.resolve(asset !== null && args.where.id === asset.id ? asset : null),
    },
    importBatch: {
      findFirst: () => Promise.resolve(inputPath === undefined ? null : { inputPath }),
    },
  }) as unknown as PrismaClient;

void test('asset service serves the original bytes of a vault-relative image through the import root', async () => {
  const readAsset = createAssetService({ prisma: createPrismaStub(imageAsset(), join(scratch.directory, 'vault')) });
  const result = await readAsset({ assetId: ASSET_ID });

  assert.equal(result.variant, 'original');
  assert.equal(result.mimeType, 'image/png');
  assert.ok(result.bytes.equals(scratch.pngBytes));
  assert.equal(result.asset.uri, `exomem://asset/${ASSET_ID}?variant=original`);
  assert.equal(result.asset.thumbnailUri, `exomem://asset/${ASSET_ID}?variant=thumbnail`);
  assert.equal(result.asset.sourceKey, 'obsidian');
});

void test('asset service renders a bounded JPEG thumbnail for images', async () => {
  const readAsset = createAssetService({ prisma: createPrismaStub(imageAsset(), join(scratch.directory, 'vault')) });
  const result = await readAsset({ assetId: ASSET_ID, variant: 'thumbnail' });
  const metadata = await sharp(result.bytes).metadata();

  assert.equal(result.mimeType, 'image/jpeg');
  assert.equal(metadata.format, 'jpeg');
  assert.equal(metadata.width, THUMBNAIL_MAX_EDGE_PX);
  assert.ok(metadata.height <= THUMBNAIL_MAX_EDGE_PX);
  assert.ok(result.bytes.length < scratch.pngBytes.length);
});

void test('asset service reads zip-stored members and absolute paths', async () => {
  const fromZip = createAssetService({
    prisma: createPrismaStub(imageAsset({ storagePath: `zip://${join(scratch.directory, 'media.zip')}#inside.png` })),
  });
  const fromAbsolute = createAssetService({
    prisma: createPrismaStub(imageAsset({ storagePath: join(scratch.directory, 'vault', 'Attachments', 'photo.png') })),
  });

  assert.ok((await fromZip({ assetId: ASSET_ID })).bytes.equals(scratch.pngBytes));
  assert.ok((await fromAbsolute({ assetId: ASSET_ID })).bytes.equals(scratch.pngBytes));
});

void test('asset service refuses originals above the link budget and points at the thumbnail', async () => {
  const readAsset = createAssetService({
    prisma: createPrismaStub(imageAsset({ fileSizeBytes: MAX_ASSET_READ_BYTES + 1 }), join(scratch.directory, 'vault')),
  });

  await assert.rejects(readAsset({ assetId: ASSET_ID }), (error: unknown) => {
    assert.ok(error instanceof AssetTooLargeError);
    assert.match(error.message, /variant=thumbnail/u);
    return true;
  });
  assert.equal((await readAsset({ assetId: ASSET_ID, variant: 'thumbnail' })).mimeType, 'image/jpeg');
});

void test('asset service has no thumbnail for audio and reports missing files and ids', async () => {
  const audio = createAssetService({
    prisma: createPrismaStub(
      imageAsset({ modality: ContentModality.AUDIO, mimeType: 'audio/mp4', storagePath: join(scratch.directory, 'memo.m4a') }),
    ),
  });
  const missingFile = createAssetService({ prisma: createPrismaStub(imageAsset({ storagePath: 'Attachments/gone.png' }), join(scratch.directory, 'vault')) });
  const noImportBatch = createAssetService({ prisma: createPrismaStub(imageAsset()) });
  const unknown = createAssetService({ prisma: createPrismaStub(null) });

  await assert.rejects(audio({ assetId: ASSET_ID, variant: 'thumbnail' }), AssetVariantUnavailableError);
  assert.equal((await audio({ assetId: ASSET_ID })).asset.thumbnailUri, undefined);
  await assert.rejects(missingFile({ assetId: ASSET_ID }), /could not be read on the Exomem device/u);
  await assert.rejects(noImportBatch({ assetId: ASSET_ID }), /no successful import batch/u);
  await assert.rejects(unknown({ assetId: ASSET_ID }), AssetNotFoundError);
});

void test('asset service hides assets whose source or every linking record is local-only', async () => {
  const readAsset = createAssetService({ prisma: createPrismaStub(imageAsset(), join(scratch.directory, 'vault')) });

  await assert.rejects(readAsset({ assetId: ASSET_ID, exclude: { sourceKeys: ['obsidian'] } }), AssetNotVisibleError);
  await assert.rejects(readAsset({ assetId: ASSET_ID, exclude: { collectionIds: [COLLECTION_ID] } }), AssetNotVisibleError);
  assert.equal((await readAsset({ assetId: ASSET_ID, exclude: { collectionIds: ['b2222222-2222-4222-8222-222222222222'] } })).variant, 'original');

  const unreferenced = createAssetService({ prisma: createPrismaStub(imageAsset({ versionAssets: [] }), join(scratch.directory, 'vault')) });

  assert.equal((await unreferenced({ assetId: ASSET_ID, exclude: { collectionIds: [COLLECTION_ID] } })).variant, 'original');

  const chatOrphan = createAssetService({ prisma: createPrismaStub(
    imageAsset({ source: { id: SOURCE_ID, key: 'telegram' }, versionAssets: [] }), join(scratch.directory, 'vault')
  ) });
  await assert.rejects(chatOrphan({ assetId: ASSET_ID, exclude: { collectionIds: [COLLECTION_ID] } }), AssetNotVisibleError);
});
