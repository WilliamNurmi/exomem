import { PrismaClient } from '@prisma/client';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { z } from 'zod';
import { getSourceDefinition } from '../../sources/registry';
import { resolveExportFiles } from '../chat-exports/files';
import { IngestionRunContext } from '../core/types';
import { SyncRecordDraft } from '../engine';
import { groupByToMap } from '../engine/grouping';
import { listeningHistoryIngestor } from '../listening-history/ingester';
import { sha256Hex } from '../shared/hash';
import { VectorizationService } from '../vectorization';
import { readScrobbles, Scrobble } from './history';

const source = getSourceDefinition('lastfm');
const rawType = 'lastfm_scrobble_export';
const normalization = 'lastfm_scrobble_v1';

async function readDrop(path: string) {
  const textPayload = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    await readFile(path)
  );
  const csv = path.toLowerCase().endsWith('.csv');
  const { username, scrobbles } = readScrobbles(textPayload, csv);
  const sha256 = sha256Hex(textPayload);
  const raw = {
    sourcePath: sha256,
    sha256,
    rawTypeKey: rawType,
    textPayload,
    fileSizeBytes: Buffer.byteLength(textPayload),
    mimeType: csv ? 'text/csv' : 'application/json',
    metadata: { filename: basename(path), username },
  };
  return {
    raw,
    rows: scrobbles.map((play) => ({
      group: sha256Hex(JSON.stringify([username.toLowerCase(), play.date])),
      path: raw.sourcePath,
      username,
      play,
    })),
  };
}

interface Row {
  readonly play: Scrobble;
  readonly group: string;
  readonly path: string;
  readonly username: string;
}
interface Slot {
  readonly index: number;
  readonly artist: string;
  readonly title: string;
  readonly album: string | null;
  readonly albumId: string | null;
  readonly witnesses: readonly Row[];
}
const storedMeta = z.object({ scrobble_group: z.string(), slot: z.number().int().nonnegative() });
const storedTrack = z.object({
  artist: z.string(),
  album: z.string().nullable(),
  album_id: z.string().nullable(),
});

// Last.fm exports have timestamps but no scrobble IDs. Match same-instant listens before allocating slots.
function matchDrop(slots: readonly Slot[], rows: readonly Row[]): Slot[] {
  const ordered = [...rows].sort(
    (a, b) =>
      a.play.artist.localeCompare(b.play.artist) ||
      a.play.track.localeCompare(b.play.track) ||
      (b.play.album ?? '').localeCompare(a.play.album ?? '')
  );
  // Removing a matched slot prevents two same-instant rows from claiming the same listen.
  const mutatingAvailable = new Set([...slots].sort((a, b) => a.index - b.index));
  let mutatingNext = slots.reduce((n, s) => Math.max(n, s.index + 1), 0);
  const sameTrack = (s: Slot, row: Row) =>
    s.title === row.play.track && s.artist === row.play.artist;
  const reserved = ordered.map((row) => {
    const slot = [...mutatingAvailable].find(
      (s) => sameTrack(s, row) && s.album === (row.play.album || null)
    );
    if (slot) mutatingAvailable.delete(slot);
    return { row, slot };
  });
  const observed = reserved.map(({ row, slot }) => {
    const prior = slot ?? [...mutatingAvailable].find((s) => sameTrack(s, row));
    if (prior) mutatingAvailable.delete(prior);
    const album = row.play.album || prior?.album || null;
    const albumId = row.play.albumId ? String(row.play.albumId) : null;
    return {
      index: prior?.index ?? mutatingNext++,
      artist: row.play.artist,
      title: row.play.track,
      album,
      albumId: albumId ?? (album === prior?.album ? prior.albumId : null),
      witnesses: [...(prior?.witnesses ?? []), row],
    };
  });
  return [...mutatingAvailable, ...observed];
}

function recordFor(slot: Slot): SyncRecordDraft {
  const { play, group, username } = slot.witnesses[slot.witnesses.length - 1];
  const occurredAt = new Date(play.date);
  const externalId = group + '/' + String(slot.index);
  const album = slot.album;
  const bodyText = [play.track, play.artist, album].filter(Boolean).join(' — ');
  const metadata = {
    normalization_version: normalization,
    artist: play.artist,
    album,
    album_id: slot.albumId,
    username,
  };
  return {
    recordTypeKey: 'music_track_play',
    collectionKey: source.key,
    externalId,
    modality: 'AUDIO',
    occurredAt,
    sourceOrderKey: occurredAt.toISOString() + '/' + externalId,
    metadata: { scrobble_group: group, slot: slot.index },
    contentSignature: sha256Hex(JSON.stringify([play.track, bodyText, metadata, play.date])),
    version: { title: play.track, bodyText, startAt: occurredAt, metadata },
    rawItemLinks: [...new Set(slot.witnesses.map((w) => w.path))].map((sourcePath) => ({
      rawTypeKey: rawType,
      sourcePath,
      derivationTypeKey: 'scrobble',
    })),
  };
}

async function load(root: string, context: IngestionRunContext) {
  const files = await resolveExportFiles(
    root,
    (path) => source.presence.fileNamePattern.test(basename(path)),
    'supply a lastfmstats-username.json or .csv dataset'
  );
  const drops = await Promise.all(files.map(readDrop));
  const unique = [...new Map(drops.map((drop) => [drop.raw.sourcePath, drop])).values()];
  const groups = groupByToMap(
    unique.flatMap((d) => d.rows),
    (r) => r.group
  );
  const stored = await context.prisma.record.findMany({
    where: { sourceId: context.sourceId, recordTypeKey: 'music_track_play' },
    orderBy: { externalId: 'asc' },
    select: { metadata: true, currentVersion: { select: { title: true, metadata: true } } },
  });
  const prior = groupByToMap(
    stored.flatMap((row) => {
      const meta = storedMeta.parse(row.metadata);
      if (!groups.has(meta.scrobble_group) || !row.currentVersion) return [];
      const track = storedTrack.parse(row.currentVersion.metadata);
      return [
        {
          group: meta.scrobble_group,
          index: meta.slot,
          artist: track.artist,
          album: track.album,
          albumId: track.album_id,
          title: row.currentVersion.title ?? '',
          witnesses: [],
        },
      ];
    }),
    (r) => r.group
  );
  const records = [...groups.entries()].flatMap(([group, rows]) =>
    [...groupByToMap(rows, (r) => r.path).values()]
      .reduce<readonly Slot[]>((slots, drop) => matchDrop(slots, drop), prior.get(group) ?? [])
      .filter((slot) => slot.witnesses.length)
      .map(recordFor)
  );
  return {
    records,
    rawItems: unique.map((d) => d.raw),
    metrics: { exports: unique.length, scrobbles: records.length },
  };
}

export const lastfmIngestor = (service: VectorizationService, createClient: () => PrismaClient) =>
  listeningHistoryIngestor(
    {
      source,
      rawType,
      recordTypes: ['music_track_play'],
      ingesterKey: 'lastfm_scrobbles',
      ingesterVersion: '1.0.0',
      chunkingVersion: 'lastfm_catalog_v1',
      staleRecords: 'keep',
      load,
    },
    service,
    createClient
  );
