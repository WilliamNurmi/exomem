import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { z } from 'zod';

import { activeRawItemWhere } from '../../query/soft-delete';
import { appleMusicInputName } from '../../sources/apple-music-files';
import { resolveExportFiles } from '../chat-exports/files';
import { IngestionRunContext } from '../core/types';
import { sha256Hex } from '../shared/hash';
import { copyZipEntry, listZipEntries, readZipBinaryFile } from '../shared/zip-archive';

export const rawType = 'apple_music_history_export';

const kinds = {
  'play activity': 'activity',
  'play history daily tracks': 'daily',
  'daily play history': 'daily',
  'track play history': 'track_history',
  'recently played tracks': 'recent',
  'recently played containers': 'recent_containers',
  'play statistics': 'statistics',
  'top content': 'top_content',
  'library tracks': 'catalog',
} as const;
export type Kind = (typeof kinds)[keyof typeof kinds] | 'library';

function kindFor(filename: string): Kind {
  if (/^library-/iu.test(filename)) return 'library';
  const name = filename
    .toLowerCase()
    .replace(/^apple music\s*[-–—]?\s*/u, '')
    .replace(/\.(json|csv)$/u, '');
  const kind = Object.entries(kinds).find(([title]) => title === name)?.[1];
  if (!kind) throw new Error('Unrecognized Apple listening history file.');
  return kind;
}

function member(filename: string, bytes: Buffer) {
  const textPayload = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  return decodedMember(filename, textPayload);
}

function decodedMember(filename: string, textPayload: string) {
  const kind = kindFor(filename);
  const sha256 = sha256Hex(textPayload);
  return {
    kind,
    sourcePath: kind + '/' + sha256,
    rawTypeKey: rawType,
    sha256,
    textPayload,
    mimeType: filename.toLowerCase().endsWith('.json') ? 'application/json' : 'text/csv',
    fileSizeBytes: Buffer.byteLength(textPayload),
    metadata: { filename },
  };
}
export type MusicMember = ReturnType<typeof member>;

async function archiveMembers(path: string, nested = false): Promise<MusicMember[]> {
  const entries = (await listZipEntries(path)).filter((name) => !name.startsWith('__MACOSX/'));
  const members = await Promise.all(
    entries
      .filter((name) => appleMusicInputName.test(basename(name)) && !/\.zip$/iu.test(name))
      .map(async (name) => member(basename(name), await readZipBinaryFile(path, name)))
  );
  if (nested) return members;
  const archives = entries.filter((name) =>
    /^apple[ _](?:media[ _]services|music[ _]activity).*\.zip$/iu.test(basename(name))
  );
  const inner = await Promise.all(
    archives.map(async (name) => {
      const dir = await mkdtemp(join(tmpdir(), 'apple-music-'));
      try {
        const innerPath = join(dir, 'media.zip');
        await copyZipEntry(path, name, innerPath);
        return await archiveMembers(innerPath, true);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    })
  );
  return [...members, ...inner.flat()];
}

export async function discoverMembers(root: string) {
  const files = await resolveExportFiles(
    root,
    (path) => appleMusicInputName.test(basename(path)),
    'supply the Apple Media Services download or extracted Apple Music files'
  );
  const members = (
    await Promise.all(
      files.map(async (path) =>
        /\.zip$/iu.test(path)
          ? archiveMembers(path)
          : [member(basename(path), await readFile(path))]
      )
    )
  ).flat();
  if (!members.length)
    throw new Error(
      'No Apple Music listening history files in this package. Check all parts of the Apple Media Services download.'
    );
  return [...new Map(members.map((item) => [item.sourcePath, item])).values()].sort((a, b) =>
    a.sourcePath.localeCompare(b.sourcePath)
  );
}

// A metadata-only drop must be able to enrich an event whose original input has moved off disk.
export async function allEvidence(context: IngestionRunContext, incoming: readonly MusicMember[]) {
  const where = { ...activeRawItemWhere(), sourceId: context.sourceId, rawTypeKey: rawType };
  const [ordered, missing] = await Promise.all([
    context.prisma.rawItem.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { sourcePath: 'asc' }],
      select: { sourcePath: true },
    }),
    context.prisma.rawItem.findMany({
      where: { ...where, sourcePath: { notIn: incoming.map((item) => item.sourcePath) } },
      select: { textPayload: true, metadata: true },
    }),
  ]);
  const restored = missing.map((row) => {
    if (row.textPayload === null)
      throw new Error('Stored Apple Music export has no payload. Restore the original export.');
    const { filename } = z.object({ filename: z.string() }).parse(row.metadata);
    return decodedMember(filename, row.textPayload);
  });
  const available = new Map([...incoming, ...restored].map((item) => [item.sourcePath, item]));
  const retained = ordered.map((row) => {
    const item = available.get(row.sourcePath);
    if (!item)
      throw new Error(
        'Stored Apple Music export checksum differs from its payload. Restore the original export.'
      );
    return item;
  });
  return [...new Map([...retained, ...incoming].map((item) => [item.sourcePath, item])).values()];
}
