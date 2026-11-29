import { createHash } from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { hashFile } from '../shared/hash';
export { hashFile } from '../shared/hash';
import { z } from 'zod';

import { resolveExportFiles } from '../chat-exports/files';

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const receipt = z.object({
  version: z.literal(1),
  database: digest,
  edits: z
    .record(
      z.string(),
      z.array(z.object({ part: z.string(), seconds: z.number().nullable(), body: z.string() }))
    )
    .optional(),
  contacts: z.record(z.string(), z.string()),
  media: z.record(z.string(), z.object({ sha256: digest, size: z.number().int().positive() })),
});
export const readSnapshot = async (input: string) => {
  const root = resolve(input);
  const latest = basename(root) === 'latest' ? root : join(root, 'latest');
  const selected = existsSync(latest)
    ? join(dirname(latest), 'snapshots', digest.parse((await readFile(latest, 'utf8')).trim()))
    : root;
  const directory = ['manifest.json', 'chat.db'].includes(basename(selected))
    ? dirname(selected)
    : selected;
  const manifest = join(directory, 'manifest.json');
  const archived =
    basename(dirname(directory)) === 'snapshots' && digest.safeParse(basename(directory)).success;
  if (archived || existsSync(manifest) || basename(selected) === 'manifest.json') {
    const raw = await readFile(manifest);
    if (createHash('sha256').update(raw).digest('hex') !== basename(dirname(manifest))) {
      throw new Error('The Messages snapshot receipt differs from its archived checksum.');
    }
    const inventory = receipt.parse(JSON.parse(raw.toString('utf8')));
    const path = join(dirname(manifest), 'chat.db');
    if ((await hashFile(path)) !== inventory.database)
      throw new Error('The Messages snapshot database failed checksum verification.');
    const objects = resolve(dirname(manifest), '../..', 'objects');
    return {
      path,
      labels: new Map(Object.entries(inventory.contacts)),
      inventory,
      objects,
      manifest,
    };
  }
  const files = await resolveExportFiles(
    selected,
    (path) => basename(path) === 'chat.db',
    'supply a copied chat.db or run pnpm export:apple-messages'
  );
  if (files.length !== 1) throw new Error('Select one Apple Messages snapshot with --source-dir.');
  return { path: resolve(files[0]), labels: new Map<string, string>() };
};
export type Snapshot = Awaited<ReturnType<typeof readSnapshot>>;
export interface LocalFile {
  readonly storagePath: string;
  readonly size: number;
  readonly sha256: string;
}
export const readLocalAttachment = async (
  snapshot: Snapshot,
  filename: string
): Promise<LocalFile | undefined> => {
  if (snapshot.inventory) {
    const entry = Object.prototype.hasOwnProperty.call(snapshot.inventory.media, filename)
      ? snapshot.inventory.media[filename]
      : undefined;
    if (!entry) return undefined;
    const storagePath = join(snapshot.objects, entry.sha256);
    if (
      statSync(storagePath).size !== entry.size ||
      (await hashFile(storagePath)) !== entry.sha256
    ) {
      throw new Error('An archived Messages attachment failed checksum verification.');
    }
    return { ...entry, storagePath };
  }
  const parts = filename.split('/');
  const index = parts.findIndex((part) => part === 'Attachments' || part === 'StickerCache');
  if (index < 0 || parts.includes('..')) return undefined;
  const root = realpathSync(dirname(snapshot.path));
  const candidate = join(root, ...parts.slice(index));
  if (!existsSync(candidate)) return undefined;
  const storagePath = realpathSync(candidate);
  const local = relative(root, storagePath);
  if (local === '..' || local.startsWith('..' + sep)) return undefined;
  const info = statSync(storagePath);
  return info.isFile() && info.size > 0
    ? { storagePath, size: info.size, sha256: await hashFile(storagePath) }
    : undefined;
};
