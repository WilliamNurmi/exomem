import { parse } from 'csv-parse/sync';
import { z } from 'zod';

import { groupByToMap } from '../engine/grouping';
import { sha256Hex } from '../shared/hash';

const zonedTime = z.iso.datetime({ offset: true });
const trackSchema = z.object({
  trackId: z.string().min(1),
  title: z.string(),
  artist: z.string().nullable(),
  album: z.string().nullable(),
  playCount: z.number().int().nonnegative(),
  lastPlayedAt: zonedTime.nullable(),
});
const librarySchema = z.object({
  format: z.literal('apple_music_library_v1'),
  libraryId: z.string().min(1),
  libraryTrackCount: z.number().int().nonnegative(),
  tracks: z.array(trackSchema),
});

export const recordTypes = [
  'music_track_play',
  'apple_music_library_play_summary',
  'apple_music_daily_track_summary',
  'apple_music_account_track_summary',
  'apple_music_report_summary',
] as const;
export interface Observation {
  readonly recordTypeKey: (typeof recordTypes)[number];
  readonly externalId: string;
  readonly title: string;
  readonly artist: string | null;
  readonly album: string | null;
  readonly occurredAt: string | null;
  readonly startAt: string | null;
  readonly endAt: string | null;
  readonly durationMs: number | null;
  readonly modality: 'AUDIO' | 'VIDEO';
  readonly metadata: Readonly<
    Record<
      string,
      string | number | boolean | readonly number[] | Readonly<Record<string, string>> | null
    >
  >;
}

export function readLibrary(text: string) {
  const parsed = librarySchema.safeParse(JSON.parse(text.replace(/^\uFEFF/u, '')) as unknown);
  if (!parsed.success)
    throw new Error('Invalid Music library snapshot. Run pnpm export:apple-music again.');
  const snapshot = parsed.data;
  if (
    snapshot.tracks.length > snapshot.libraryTrackCount ||
    new Set(snapshot.tracks.map((t) => t.trackId)).size !== snapshot.tracks.length
  ) {
    throw new Error('Inconsistent Music track list. Export the library again.');
  }
  const observations = snapshot.tracks
    .filter((track) => track.playCount > 0 || track.lastPlayedAt !== null)
    .map((track): Observation => {
      const date = track.lastPlayedAt && new Date(track.lastPlayedAt).toISOString();
      return {
        recordTypeKey: 'apple_music_library_play_summary',
        externalId: sha256Hex(
          JSON.stringify([snapshot.libraryId, track.trackId, track.playCount, date])
        ),
        title: track.title || 'Untitled library track',
        artist: track.artist,
        album: track.album,
        occurredAt: date,
        startAt: null,
        endAt: null,
        durationMs: null,
        modality: 'AUDIO',
        metadata: {
          play_count: track.playCount,
          last_played_at: date,
          track_id: track.trackId,
          library_id: snapshot.libraryId,
        },
      };
    });
  return { observations, ignoredActivityRows: 0 };
}

type CsvRow = Readonly<Record<string, string | undefined>>;
export function appleTimestamp(value: string | undefined, location: string): string | null {
  if (!value) return null;
  if (/^\d{10}$|^\d{13}$/u.test(value)) {
    return new Date(Number(value) * (value.length === 10 ? 1000 : 1)).toISOString();
  }
  const normalized = value
    .trim()
    .replace(/ UTC$/u, 'Z')
    .replace(' ', 'T')
    .replace(/([+-]\d{2})(\d{2})$/u, '$1:$2');
  if (!zonedTime.safeParse(normalized).success)
    throw new Error(
      `Invalid Apple Music timestamp at ${location}. Supply the original timestamp with its UTC offset.`
    );
  return new Date(normalized).toISOString();
}

function duration(value: string | undefined, rowNumber: number) {
  if (!value) return null;
  const milliseconds = Number(value);
  if (!/^\d+$/u.test(value) || milliseconds > 2147483647)
    throw new Error(
      `Invalid play duration at CSV row ${rowNumber}. Check the original Apple download.`
    );
  return milliseconds;
}

function activity(row: CsvRow, rowNumber: number): Observation | null {
  const kind = row['event type'] || row['activity type'];
  const endReason = row['end reason type'] || null;
  if ((kind && kind !== 'PLAY_END') || endReason === 'SCRUB_END' || endReason === 'FAILED_TO_LOAD')
    return null;
  const location = 'CSV row ' + String(rowNumber);
  const startAt = appleTimestamp(row['event start timestamp'], location);
  const endAt = appleTimestamp(row['event end timestamp'], location);
  const occurredAt = endAt ?? startAt ?? appleTimestamp(row['event timestamp'], location);
  if (occurredAt === null)
    throw new Error(
      `Missing playback time at CSV row ${rowNumber}. Supply the original Apple Music Play Activity CSV.`
    );
  const eventId = row['event id'] || null;
  const itemId = row['song identifier'] || row['track identifier'] || row['content id'] || null;
  const durationMs = duration(row['play duration milliseconds'], rowNumber);
  const identity = eventId
    ? [eventId]
    : [startAt, endAt, occurredAt, row['device identifier'] || null, itemId, durationMs, endReason];
  return {
    recordTypeKey: 'music_track_play',
    externalId: sha256Hex(JSON.stringify([row['apple id number'] || null, identity])),
    title: row['song name'] || row['content name'] || 'Unidentified Apple Music play',
    artist: row['artist name'] || null,
    album: row['album name'] || null,
    occurredAt,
    startAt,
    endAt,
    durationMs,
    modality: row['media type'] === 'VIDEO' ? 'VIDEO' : 'AUDIO',
    metadata: { event_id: eventId, item_id: itemId, end_reason: endReason },
  };
}

function activityHeaders(headers: string[]) {
  const columns = headers.map((header) => header.trim().toLowerCase());
  if (
    !['event start timestamp', 'event end timestamp', 'event timestamp'].some((name) =>
      columns.includes(name)
    ) ||
    !columns.includes('play duration milliseconds')
  ) {
    throw new Error(
      'Missing playback columns. Supply Apple Music Play Activity.csv from Apple Media Services information.'
    );
  }
  if (new Set(columns).size !== columns.length)
    throw new Error('Duplicate Apple Music CSV column. Check the original download.');
  return columns;
}

export function readActivity(text: string) {
  // Project each row before collecting it so unrelated device and account fields stay in raw storage.
  let mutatingRowCount = 0;
  if (!text.trim())
    throw new Error('Empty Apple Music CSV. Supply the original file including its header.');
  // csv-parse invokes the projection callback once per row, including ignored events.
  const mutatingEvents: Observation[] = [];
  parse<CsvRow>(text, {
    bom: true,
    skip_empty_lines: true,
    columns: activityHeaders,
    on_record: (row) => {
      const event = activity(row, ++mutatingRowCount + 1);
      if (event) mutatingEvents.push(event);
      return null;
    },
  });
  const observations = Array.from(
    groupByToMap(mutatingEvents, (event) => event.externalId).values()
  ).flatMap((group) => {
    if (group[0].metadata.event_id !== null) return group;
    // Indistinguishable event times can occur more than once in one export. Catalog text only breaks ties.
    return [...group]
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      .map((event, index) => ({
        ...event,
        externalId: event.externalId + '/' + String(index),
      }));
  });
  return { observations, ignoredActivityRows: mutatingRowCount - mutatingEvents.length };
}
