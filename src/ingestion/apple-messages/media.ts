import type { ContentModality, PrismaClient } from '@prisma/client';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import type { SourceSyncBundle } from '../engine';
import { storedFileSizeBytes } from '../shared/file-size';
import { splitIntoBatches } from '../shared/batching';
import type { Attachment, History } from './read';
import { hashFile, readLocalAttachment, type LocalFile, type Snapshot } from './snapshot';

export const RAW_ATTACHMENT = 'apple_messages_attachment';
export const attachmentPath = (guid: string) => 'attachment/' + guid;
const mimeByExtension: Readonly<Record<string, string | undefined>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  heic: 'image/heic',
  heif: 'image/heif',
  webp: 'image/webp',
  mov: 'video/quicktime',
  mp4: 'video/mp4',
  m4a: 'audio/mp4',
  caf: 'audio/x-caf',
  amr: 'audio/amr',
  pdf: 'application/pdf',
};
export const mimeType = (a: Attachment) =>
  a.mime ??
  mimeByExtension[
    extname(a.name ?? a.filename ?? '')
      .slice(1)
      .toLowerCase()
  ] ??
  null;
export const modality = (mime: string | null): ContentModality => {
  if (mime?.startsWith('image/')) return 'IMAGE';
  if (mime?.startsWith('audio/')) return 'AUDIO';
  if (mime?.startsWith('video/')) return 'VIDEO';
  return 'MIXED';
};

export const loadMedia = async (
  prisma: PrismaClient,
  sourceId: string,
  snapshot: Snapshot,
  history: History,
  batchSize: number
) => {
  const attachments = new Map(
    history.events.flatMap((e) => e.attachments.map((a) => [a.guid, a] as const))
  );
  // Each hash streams an open file. Bound descriptors independently of archive size.
  const observed = new Map<string, LocalFile | undefined>();
  for (const batch of splitIntoBatches([...attachments.values()], 16)) {
    const entries = await Promise.all(
      batch.map(
        async (attachment) =>
          [
            attachment.guid,
            attachment.filename
              ? await readLocalAttachment(snapshot, attachment.filename)
              : undefined,
          ] as const
      )
    );
    entries.forEach(([guid, file]) => observed.set(guid, file));
  }
  // A later partial snapshot may still identify a file whose bytes an earlier import retained.
  const missing = [...observed].flatMap(([guid, file]) => (file ? [] : [attachmentPath(guid)]));
  const previous = new Map<string, LocalFile>();
  for (const batch of splitIntoBatches(missing, batchSize)) {
    const rows = await prisma.rawItem.findMany({
      where: { sourceId, rawTypeKey: RAW_ATTACHMENT, sourcePath: { in: [...batch] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { filePath: true, sha256: true, sourcePath: true },
    });
    for (const row of rows) {
      if (!row.filePath || !row.sha256 || previous.has(row.sourcePath)) continue;
      const info = await stat(row.filePath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (info?.isFile() && (await hashFile(row.filePath)) === row.sha256)
        previous.set(row.sourcePath, {
          storagePath: row.filePath,
          size: info.size,
          sha256: row.sha256,
        });
    }
  }
  const files = new Map(
    [...observed].map(([guid, file]) => [guid, file ?? previous.get(attachmentPath(guid))])
  );
  const rawItems = [...attachments.values()].flatMap((a) => {
    const file = files.get(a.guid);
    return file
      ? [
          {
            rawTypeKey: RAW_ATTACHMENT,
            sourcePath: attachmentPath(a.guid),
            externalId: a.guid,
            filePath: file.storagePath,
            sha256: file.sha256,
            mimeType: mimeType(a),
            fileSizeBytes: storedFileSizeBytes(file.size),
            metadata: {},
          },
        ]
      : [];
  });
  const assets = new Map(
    [...attachments.values()].flatMap((a) => {
      const file = files.get(a.guid);
      return file
        ? [
            [
              file.storagePath,
              {
                storagePath: file.storagePath,
                sha256: file.sha256,
                mimeType: mimeType(a),
                modality: modality(mimeType(a)),
                fileSizeBytes: storedFileSizeBytes(file.size),
                metadata: {},
              },
            ] as const,
          ]
        : [];
    })
  );
  const versionAssetLinks = history.events.flatMap((e) => {
    const links = e.attachments.flatMap((a, sortOrder) => {
      const file = files.get(a.guid);
      return file
        ? [
            [
              file.storagePath,
              {
                ownerRecordTypeKey: e.kind,
                ownerExternalId: e.id,
                storagePath: file.storagePath,
                roleKey: 'attachment',
                sortOrder,
                metadata: { attachment_guid: a.guid },
              },
            ] as const,
          ]
        : [];
    });
    return [...new Map(links).values()];
  });
  const bundle: Pick<SourceSyncBundle, 'rawItems' | 'mediaAssets' | 'versionAssetLinks'> = {
    rawItems,
    mediaAssets: [...assets.values()],
    versionAssetLinks,
  };
  return { files, bundle };
};
