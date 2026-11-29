import { constants, existsSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { splitIntoBatches } from '../shared/batching';
import { hashFile, sha256Hex } from '../shared/hash';

const receiptSchema = z.object({
  format: z.literal(1),
  domain: z.literal('AppDomainGroup-group.net.whatsapp.WhatsApp.shared'),
  files: z.array(
    z.object({
      path: z.string(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/u),
      size: z.number().int().nonnegative(),
      mime: z.string().nullable(),
    })
  ),
});
export type SnapshotFile = z.infer<typeof receiptSchema>['files'][number] & {
  readonly storagePath: string;
};
export interface Snapshot {
  readonly files: ReadonlyMap<string, SnapshotFile>;
  readonly checksum: string;
}

const isArchivedReceipt = (path: string) =>
  basename(dirname(path)) === 'snapshots' && /^[0-9a-f]{64}\.json$/u.test(basename(path));

export const findSnapshot = (input: string): string | undefined => {
  if (basename(input) === 'snapshot.json' || isArchivedReceipt(input)) {
    if (!existsSync(input)) throw new Error('The selected WhatsApp inventory file does not exist.');
    return input;
  }
  return [join(input, 'ios', 'snapshot.json'), join(input, 'snapshot.json')].find(existsSync);
};

export const mediaPaths = (path: string): readonly string[] => {
  if (
    path.includes('\\') ||
    path.split('/').some((part) => part === '' || part === '..' || part === '.')
  )
    return [];
  const isMediaPath = /^(?:Message|Media|stickers|gif)\//iu.test(path);
  return isMediaPath ? ['Message/' + path, path] : ['Message/' + path];
};

export const verifiedObjectSize = async (
  path: string,
  checksum: string
): Promise<number | undefined> => {
  try {
    const info = await stat(path);
    return info.isFile() && (await hashFile(path)) === checksum ? info.size : undefined;
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    )
      return undefined;
    throw error;
  }
};

export const loadSnapshot = async (receiptPath: string): Promise<Snapshot> => {
  const text = await readFile(receiptPath, 'utf8');
  const receipt = receiptSchema.parse(JSON.parse(text));
  const checksum = sha256Hex(text);
  const archived = isArchivedReceipt(receiptPath);
  if (archived && basename(receiptPath) !== checksum + '.json') {
    throw new Error('The archived WhatsApp inventory does not match its checksum.');
  }
  const root = resolve(dirname(receiptPath), archived ? '..' : '.');
  const files = new Map(
    receipt.files.map((file) => [
      file.path,
      {
        ...file,
        storagePath: join(root, 'objects', file.sha256.slice(0, 2), file.sha256),
      },
    ])
  );
  if (files.size !== receipt.files.length || !files.has('ChatStorage.sqlite')) {
    throw new Error('Invalid WhatsApp snapshot. Stage the completed Finder backup again.');
  }
  const objects = new Map([...files.values()].map((file) => [file.sha256, file]));
  if (receipt.files.some((file) => objects.get(file.sha256)?.size !== file.size)) {
    throw new Error(
      'The WhatsApp inventory gives conflicting sizes for the same object. Run pnpm export:whatsapp again.'
    );
  }
  await splitIntoBatches([...objects.values()], 16).reduce(async (previous, batch) => {
    await previous;
    await Promise.all(
      batch.map(async (file) => {
        if ((await verifiedObjectSize(file.storagePath, file.sha256)) !== file.size) {
          throw new Error(
            'A staged WhatsApp file is missing or differs from its inventory. Run pnpm export:whatsapp again.'
          );
        }
      })
    );
  }, Promise.resolve());
  return { files, checksum };
};

export const readDatabase = async <T>(
  snapshot: Snapshot,
  name: string,
  read: (db: DatabaseSync) => T
): Promise<T | undefined> => {
  if (!snapshot.files.has(name)) return undefined;
  // SQLite can write shared memory beside a WAL even when the connection is read-only.
  const scratch = await mkdtemp(join(tmpdir(), 'exomem-whatsapp-'));
  const path = join(scratch, 'database');
  try {
    await Promise.all(
      ['', '-wal', '-journal'].map(async (suffix) => {
        const file = snapshot.files.get(name + suffix);
        if (file) await copyFile(file.storagePath, path + suffix, constants.COPYFILE_FICLONE);
      })
    );
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return read(db);
    } finally {
      db.close();
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
};
