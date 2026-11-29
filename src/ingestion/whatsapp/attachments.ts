import type { PrismaClient } from '@prisma/client';
import { splitIntoBatches } from '../shared/batching';
import { History } from './read';
import { mediaPaths, SnapshotFile, verifiedObjectSize } from './snapshot';

export const RAW_FILE = 'whatsapp_ios_file';

export const restoreKnownAttachments = async (
  prisma: PrismaClient,
  sourceId: string,
  history: History,
  batchSize: number
): Promise<History> => {
  const missing = new Set(
    history.events.flatMap((event) =>
      event.attachments.flatMap((attachment) =>
        attachment.file ? [] : mediaPaths(attachment.path)
      )
    )
  );
  const previousFiles = new Map<string, SnapshotFile>();
  await splitIntoBatches([...missing], batchSize).reduce(async (previous, batch) => {
    await previous;
    const files = await prisma.rawItem.findMany({
      where: { sourceId, rawTypeKey: RAW_FILE, sourcePath: { in: [...batch] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        sourcePath: true,
        filePath: true,
        sha256: true,
        mimeType: true,
      },
    });
    for (const file of files) {
      if (!file.filePath || !file.sha256 || previousFiles.has(file.sourcePath)) continue;
      const size = await verifiedObjectSize(file.filePath, file.sha256);
      if (size !== undefined) {
        previousFiles.set(file.sourcePath, {
          path: file.sourcePath,
          storagePath: file.filePath,
          sha256: file.sha256,
          mime: file.mimeType,
          size,
        });
      }
    }
  }, Promise.resolve());
  if (!previousFiles.size) return history;
  return {
    ...history,
    events: history.events.map((event) => ({
      ...event,
      attachments: event.attachments.map((attachment) => ({
        ...attachment,
        file:
          attachment.file ??
          mediaPaths(attachment.path)
            .map((path) => previousFiles.get(path))
            .find((file) => file !== undefined),
      })),
    })),
  };
};
