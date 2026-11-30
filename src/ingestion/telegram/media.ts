import type { ContentModality, PrismaClient } from '@prisma/client';
import { realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, relative, resolve, sep, win32 } from 'node:path';
import type { SyncMediaAssetDraft, SyncRawItemDraft, SyncVersionAssetLinkDraft } from '../engine';
import { splitIntoBatches } from '../shared/batching';
import { storedFileSizeBytes } from '../shared/file-size';
import { hashFile, sha256Hex } from '../shared/hash';
import { fields, label, MESSAGE, type Fields, type TelegramEvent } from './read';

export const RAW_MEDIA = 'telegram_attachment';
const MEDIA_ROLES = [
  'photo',
  'file',
  'thumbnail',
  'contact_vcard',
  'poster_photo',
  'author_photo',
] as const;
type Role = (typeof MEDIA_ROLES)[number];
const mimeByExtension: Record<string, string | undefined> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.pdf': 'application/pdf',
  '.tgs': 'application/x-tgsticker',
  '.vcf': 'text/vcard',
};
const mediaModality = (mime: string | null): ContentModality =>
  mime?.startsWith('image/')
    ? 'IMAGE'
    : mime?.startsWith('video/')
      ? 'VIDEO'
      : mime?.startsWith('audio/')
        ? 'AUDIO'
        : 'MIXED';

export function messageModality(
  body: string,
  attachments: readonly { role: Role; mime_type: string | null }[]
): ContentModality {
  if (!attachments.length) return 'TEXT';
  if (body) return 'MIXED';
  const primary = attachments.filter((a) => a.role !== 'thumbnail');
  return primary.length === 1 ? mediaModality(primary[0].mime_type) : 'MIXED';
}

const positiveInteger = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 2147483647
    ? value
    : undefined;

function blockReferences(event: TelegramEvent, node: Fields, blockPath: string) {
  return MEDIA_ROLES.flatMap((role) => {
    const path = label(
      role === 'contact_vcard'
        ? (fields(node.contact_information).vcard ?? node.contact_vcard)
        : node[role]
    );
    const skipReason = blockPath && label(node[role + '_skip_reason']);
    if (!path && !skipReason) return [];
    const exportedPath = path ?? '';
    const omitted =
      Boolean(skipReason) ||
      /^\(File (?:unavailable|exceeds maximum size|not included)\b.*\)$/iu.test(exportedPath);
    const name = role === 'file' ? label(node.file_name) : undefined;
    const mime =
      (role === 'file' ? label(node.mime_type) : undefined) ??
      mimeByExtension[extname(name ?? exportedPath).toLowerCase()] ??
      (role.includes('photo') ? 'image/jpeg' : null);
    const expectedSize = node[role === 'file' ? 'file_size' : role + '_file_size'];
    // Export filenames can change. Only carry older bytes forward when the message and its media description still agree.
    const description = JSON.stringify([
      role,
      role === 'file' ? node.mime_type : null,
      name,
      expectedSize,
      node.media_type,
      node.width,
      node.height,
      node.duration_seconds,
      ...(blockPath ? [node.document_id, node[role + '_id']] : []),
    ]);
    const slot = blockPath ? blockPath + '/' + role : role;
    return [
      {
        event,
        node,
        slot,
        role,
        path: exportedPath,
        omitted,
        mime,
        name: name ? basename(name) : undefined,
        sourcePath: 'attachment/' + event.id + '/' + slot,
        description,
      },
    ];
  });
}
function richMediaReferences(
  event: TelegramEvent,
  value: unknown,
  path: string
): ReturnType<typeof blockReferences> {
  if (Array.isArray(value))
    return value.flatMap((item, index) => richMediaReferences(event, item, path + '/' + index));
  if (value === null || typeof value !== 'object') return [];
  const node = fields(value);
  return [
    ...blockReferences(event, node, path),
    ...Object.entries(node).flatMap(([key, child]) =>
      richMediaReferences(event, child, path + '/' + key)
    ),
  ];
}

function references(event: TelegramEvent) {
  return [
    ...blockReferences(event, event.raw, ''),
    ...richMediaReferences(event, event.raw.rich_message, 'rich_message'),
  ];
}
type Reference = ReturnType<typeof references>[number];
interface MediaFile {
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}
function isWithin(root: string, path: string) {
  const local = relative(root, path);
  return local !== '..' && !local.startsWith('..' + sep) && !isAbsolute(local);
}
export async function readTelegramFile(
  root: string,
  exportedPath: string,
  locator: string
): Promise<MediaFile | undefined> {
  if (
    win32.isAbsolute(exportedPath) ||
    exportedPath.split(/[\\/]/u).includes('..') ||
    /^[\w+.-]+:\/\//u.test(exportedPath)
  )
    throw new Error('Unsafe attachment path at ' + locator);
  const path = await realpath(resolve(root, exportedPath)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  });
  if (!path) return undefined;
  if (!isWithin(root, path))
    throw new Error('Attachment resolves outside the Telegram export at ' + locator);
  const info = await stat(path);
  return info.isFile() ? { path, size: info.size, sha256: await hashFile(path) } : undefined;
}
async function recoverFiles(prisma: PrismaClient, sourceId: string, missing: readonly Reference[]) {
  const recovered = new Map<string, MediaFile>();
  const knownHashes = new Map<string, string>();
  for (const batch of splitIntoBatches(missing, 300)) {
    const previous = await prisma.$queryRaw<
      { slot: string; path: string; sha: string; description: string }[]
    >`
      WITH wanted AS (SELECT * FROM jsonb_to_recordset(${JSON.stringify(
        batch.map((r) => ({
          slot: r.sourcePath,
          message: r.event.id,
          role: r.slot,
        }))
      )}::jsonb) AS w(slot text,message text,role text))
      SELECT w.slot, a.storage_path AS path,a.sha256 AS sha,l.metadata->>'description' AS description
      FROM wanted w JOIN records r ON r.source_id=${sourceId}::uuid AND r.record_type_key=${MESSAGE}
        AND r.external_id=w.message JOIN record_version_assets l ON l.record_version_id=r.current_version_id AND l.role_key=w.role
        JOIN media_assets a ON a.id=l.media_asset_id
      UNION ALL
      SELECT w.slot,i.file_path,i.sha256,i.metadata->>'description' FROM wanted w
      JOIN LATERAL (SELECT file_path,sha256,metadata FROM raw_items WHERE source_id=${sourceId}::uuid
        AND raw_type_key=${RAW_MEDIA} AND source_path=w.slot ORDER BY created_at DESC,id DESC LIMIT 1) i ON true`;
    for (const ref of batch) {
      const prior = previous.find(
        (row) => row.slot === ref.sourcePath && row.description === ref.description
      );
      if (!prior?.path || !prior.sha) continue;
      knownHashes.set(ref.sourcePath, prior.sha);
      const info = await stat(prior.path).catch(() => undefined);
      if (info?.isFile() && (await hashFile(prior.path)) === prior.sha)
        recovered.set(ref.sourcePath, { path: prior.path, size: info.size, sha256: prior.sha });
    }
  }
  return { recovered, knownHashes };
}
export async function buildTelegramMedia(
  prisma: PrismaClient,
  sourceId: string,
  root: string,
  events: readonly TelegramEvent[],
  later: ReadonlyMap<string, { root: string; older: TelegramEvent }> = new Map()
) {
  const refs = events.flatMap(references);
  const files = new Map<string, MediaFile>();
  for (const batch of splitIntoBatches(refs, 12)) {
    const rows = await Promise.all(
      batch.map(async (ref) => ({
        ref,
        file: ref.omitted
          ? undefined
          : await readTelegramFile(
              later.get(ref.event.id)?.root ?? root,
              ref.path,
              ref.event.locator
            ),
      }))
    );
    rows.forEach(({ ref, file }) => {
      if (file) files.set(ref.sourcePath, file);
    });
  }
  const { recovered, knownHashes } = await recoverFiles(
    prisma,
    sourceId,
    refs.filter((r) => !files.has(r.sourcePath))
  );
  // An older export can fill a gap in the newer manifest without changing its caption or attachment description.
  for (const ref of refs.filter((r) => !files.has(r.sourcePath) && !recovered.has(r.sourcePath))) {
    const older = later.get(ref.event.id)?.older;
    const match =
      older &&
      references(older).find(
        (r) => r.slot === ref.slot && r.description === ref.description && !r.omitted
      );
    const file = match && (await readTelegramFile(root, match.path, older.locator));
    const known = knownHashes.get(ref.sourcePath);
    if (file && (!known || file.sha256 === known)) recovered.set(ref.sourcePath, file);
  }
  const summaries = new Map<
    string,
    {
      role: Role;
      slot: string;
      name: string | null;
      status: string;
      sha256: string | null;
      mime_type: string | null;
    }[]
  >();
  const rawItems: SyncRawItemDraft[] = [];
  const assets = new Map<string, SyncMediaAssetDraft>();
  const evidence = new Map<string, string[]>();
  const links: SyncVersionAssetLinkDraft[] = [];
  refs.forEach((ref) => {
    const file = files.get(ref.sourcePath) ?? recovered.get(ref.sourcePath);
    const mime = ref.mime ?? (file && mimeByExtension[extname(file.path).toLowerCase()]) ?? null;
    const status = file ? 'available' : ref.omitted ? 'omitted' : 'missing';
    summaries.set(ref.event.id, [
      ...(summaries.get(ref.event.id) ?? []),
      {
        role: ref.role,
        slot: ref.slot,
        status,
        name: ref.name ?? (file ? basename(file.path) : !ref.omitted ? basename(ref.path) : null),
        sha256: file?.sha256 ?? null,
        mime_type: mime,
      },
    ]);
    if (!file) return;
    const bytes = storedFileSizeBytes(file.size);
    const evidencePath =
      ref.sourcePath + '/' + sha256Hex(JSON.stringify([ref.description, file.path, file.sha256]));
    evidence.set(ref.event.id, [...(evidence.get(ref.event.id) ?? []), evidencePath]);
    rawItems.push({
      rawTypeKey: RAW_MEDIA,
      sourcePath: evidencePath,
      filePath: file.path,
      sha256: file.sha256,
      fileSizeBytes: bytes,
      mimeType: mime,
      metadata: { description: ref.description },
    });
    const original = ref.role === 'file' || ref.role === 'photo';
    assets.set(file.path, {
      storagePath: file.path,
      sha256: file.sha256,
      fileSizeBytes: bytes,
      modality: mediaModality(mime),
      width: original ? positiveInteger(ref.node.width) : undefined,
      height: original ? positiveInteger(ref.node.height) : undefined,
      durationMs:
        ref.role === 'file' ? positiveInteger(Number(ref.node.duration_seconds) * 1000) : undefined,
      mimeType: mime,
      metadata: {},
    });
    links.push({
      ownerRecordTypeKey: MESSAGE,
      ownerExternalId: ref.event.id,
      storagePath: file.path,
      roleKey: ref.slot,
      sortOrder: (summaries.get(ref.event.id)?.length ?? 1) - 1,
      metadata: { description: ref.description },
    });
  });
  return {
    summaries,
    evidence,
    rawItems,
    mediaAssets: [...assets.values()],
    versionAssetLinks: links,
    unavailable: refs.length - files.size - recovered.size,
  };
}
