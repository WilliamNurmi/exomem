import { parse } from 'csv-parse/sync';
import { z } from 'zod';

import { groupByToMap } from '../engine/grouping';
import { sha256Hex } from '../shared/hash';
import { MusicMember } from './files';
import { appleTimestamp, Observation } from './history';
import { isReport, readReport } from './reports';

type Row = Readonly<Record<string, string | undefined>>;
const clean = (value?: string) =>
  value?.trim() && !/^(?:n\/a|null|unknown)$/iu.test(value.trim()) ? value.trim() : null;
export const keyText = (text: string) => text.normalize('NFC').trim().toLowerCase();

export interface CatalogEntry {
  readonly id: string | null;
  readonly title: string;
  readonly artist: string | null;
  readonly album: string | null;
  readonly path: string;
  readonly day: string | null;
  readonly hours: readonly number[];
}

function sourceRows(member: MusicMember): Row[] {
  if (member.mimeType === 'application/json') {
    const input: unknown = JSON.parse(member.textPayload.replace(/^\uFEFF/u, ''));
    const rows = z.array(z.record(z.string(), z.unknown())).parse(input);
    return rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([name, value]) => [
          keyText(name),
          typeof value === 'string' || typeof value === 'number' ? String(value) : undefined,
        ])
      )
    );
  }
  if (!member.textPayload.trim())
    throw new Error('Empty Apple Music companion CSV. Supply the original header.');
  return parse<Row>(member.textPayload, {
    bom: true,
    skip_empty_lines: true,
    columns: (headers: string[]) => {
      const names = headers.map(keyText);
      if (
        !names.some((name) =>
          [
            'track description',
            'title',
            'song name',
            'track name',
            'track identifier',
            'track reference',
          ].includes(name)
        ) ||
        (member.kind === 'daily' && !names.includes('date played'))
      )
        throw new Error(
          'Missing track columns in ' +
            member.metadata.filename +
            '. Supply the original Apple Music export.'
        );
      return names;
    },
  });
}

function integer(value: string | undefined, label: string) {
  const numberText = clean(value);
  if (!numberText) return null;
  if (!/^\d+$/u.test(numberText) || !Number.isSafeInteger(Number(value)))
    throw new Error('Invalid ' + label + ' in Apple listening history.');
  return Number(value);
}

function parseDay(value: string | undefined) {
  const day = (value ?? '').trim().replace(/^(\d{4})(\d{2})(\d{2})$/u, '$1-$2-$3');
  if (!z.iso.date().safeParse(day).success)
    throw new Error('Invalid Date Played in Apple daily track history.');
  return day;
}

function parseHours(value: string | undefined) {
  const hourText = clean(value);
  if (!hourText) return [];
  const hours = hourText.split(',').map((hour) => integer(hour, 'hour'));
  if (hours.some((hour) => hour === null || hour > 23))
    throw new Error('Expected Apple daily track hours between 0 and 23.');
  return [...new Set(hours as number[])].sort((a, b) => a - b);
}

function catalogEntry(member: MusicMember, row: Row): CatalogEntry {
  const description = clean(row['track description']) ?? '';
  const separator = description.indexOf(' - ');
  const artist =
    clean(row.artist) ??
    clean(row['artist name']) ??
    (separator < 0 ? null : clean(description.slice(0, separator)));
  const title =
    clean(row.title) ??
    clean(row['song name']) ??
    clean(row['track name']) ??
    (separator < 0 ? description : clean(description.slice(separator + 3)));
  // The library's Track Identifier belongs to its local library, distinct from its Apple Music catalog identifier.
  const id =
    member.kind === 'catalog'
      ? clean(row['apple music track identifier'])
      : (clean(row['track identifier']) ?? clean(row['track reference']));
  if (!id && !title)
    throw new Error(
      'Missing track identity in ' + member.metadata.filename + '. Check the original export.'
    );
  return {
    id,
    title: title || id || '',
    artist,
    album: clean(row.album) ?? clean(row['album name']),
    path: member.sourcePath,
    day: member.kind === 'daily' ? parseDay(row['date played']) : null,
    hours: member.kind === 'daily' ? parseHours(row.hours) : [],
  };
}

export interface Witness {
  readonly observation: Observation;
  readonly paths: readonly string[];
}
interface TrackRow {
  readonly row: Row;
  readonly track: CatalogEntry;
}
export const breakdownFields = [
  'country',
  'end reason type',
  'source type',
  'media type',
  'ignore for recommendations',
] as const;

function dayIdentity(track: CatalogEntry) {
  return JSON.stringify([track.day, track.id ?? [keyText(track.title), track.artist]]);
}
function dailySummary(rows: readonly TrackRow[], member: MusicMember): Witness {
  const { track } = rows[0];
  const total = (column: string) => {
    const values = rows.map(({ row }) => integer(row[column], column));
    return values.every((value) => value !== null)
      ? values.reduce<number>((a, b) => a + Number(b), 0)
      : null;
  };
  return {
    paths: [member.sourcePath],
    observation: {
      recordTypeKey: 'apple_music_daily_track_summary',
      externalId: sha256Hex(dayIdentity(track)),
      title: track.title,
      artist: track.artist,
      album: track.album,
      modality: rows[0].row['media type'] === 'VIDEO' ? 'VIDEO' : 'AUDIO',
      occurredAt: track.day + 'T00:00:00.000Z',
      startAt: null,
      endAt: null,
      durationMs: null,
      metadata: {
        precision: 'day',
        date_played: track.day,
        ...Object.fromEntries(breakdownFields.map((field) => [field, clean(rows[0].row[field])])),
        hours: [...new Set(rows.flatMap((r) => r.track.hours))].sort((a, b) => a - b),
        hours_complete: rows.every((r) => r.track.hours.length > 0),
        item_id: track.id,
        play_count: total('play count'),
        skip_count: total('skip count'),
        total_play_duration_ms: total('play duration milliseconds'),
      },
    },
  };
}

function accountSummary({ row, track }: TrackRow, member: MusicMember): Witness[] {
  const date =
    clean(row['last event end timestamp']) ??
    clean(row['last played date']) ??
    clean(row['last event start timestamp']) ??
    clean(row['last played timestamp']) ??
    clean(row['last played']) ??
    clean(row['date played']);
  const count = integer(
    row['total plays'] ?? row['track play count'] ?? row['play count'],
    'play count'
  );
  const skips = integer(row['total skips'] ?? row['skip count'], 'skip count');
  const duration = integer(row['total play duration in millis'], 'total duration');
  if (!date && !count && !skips && !duration) return [];
  const dayPrecision = date !== null && /^\d{4}-?\d{2}-?\d{2}$/u.test(date);
  const occurredAt = date
    ? dayPrecision
      ? parseDay(date) + 'T00:00:00.000Z'
      : appleTimestamp(date, member.metadata.filename)
    : null;
  const container = clean(row['container reference']) ?? clean(row['container description']);
  const id = track.id ?? clean(row['track identifier']) ?? [track.title, track.artist];
  return [
    {
      paths: [member.sourcePath],
      observation: {
        recordTypeKey: 'apple_music_account_track_summary',
        externalId: sha256Hex(
          JSON.stringify([member.kind, id, container, occurredAt, count, skips])
        ),
        title: track.title,
        artist: track.artist,
        album: track.album,
        occurredAt,
        startAt: null,
        endAt: null,
        durationMs: null,
        modality: row['media type'] === 'VIDEO' ? 'VIDEO' : 'AUDIO',
        metadata: {
          item_id: track.id,
          summary_source: member.kind,
          container,
          precision: date ? (dayPrecision ? 'day' : 'timestamp') : null,
          last_played_at: dayPrecision ? date && parseDay(date) : occurredAt,
          first_event_timestamp: clean(row['first event timestamp']),
          play_count: count,
          skip_count: skips,
          total_play_duration_ms: duration,
        },
      },
    },
  ];
}
export function readCompanion(member: MusicMember) {
  if (isReport(member)) return { catalog: [], witnesses: readReport(member) };
  const entries = sourceRows(member).map((row) => ({ row, track: catalogEntry(member, row) }));
  // Apple can split a track/day across source types, countries and end reasons.
  const witnesses =
    member.kind === 'daily'
      ? [
          ...groupByToMap(entries, ({ track, row }) =>
            JSON.stringify([
              dayIdentity(track),
              ...breakdownFields.map((field) => clean(row[field])),
            ])
          ).values(),
        ].map((rows) => dailySummary(rows, member))
      : entries.flatMap((entry) => accountSummary(entry, member));
  return { catalog: entries.map((entry) => entry.track), witnesses };
}
export function catalogLookup(catalog: readonly CatalogEntry[]) {
  // Collapse repeated catalog descriptions before looking up popular tracks across years of daily rows.
  const descriptions = [
    ...new Map(
      catalog.map((entry) => [
        JSON.stringify([entry.id, entry.title, entry.artist, entry.album, entry.path]),
        entry,
      ])
    ).values(),
  ];
  const byId = groupByToMap(descriptions, (row) => row.id ?? '');
  const byTitle = groupByToMap(descriptions, (row) => keyText(row.title));
  const byDayTitle = groupByToMap(
    catalog.filter((row) => row.day),
    (row) => JSON.stringify([row.day, keyText(row.title)])
  );
  return (witness: Witness): Witness => {
    const play = witness.observation;
    if (play.recordTypeKey === 'apple_music_report_summary') return witness;
    const id = play.metadata.item_id;
    const hasExactId = typeof id === 'string' && byId.has(id);
    const named = byTitle.get(keyText(play.title)) ?? [];
    const candidates =
      typeof id === 'string' ? (byId.get(id) ?? named.filter((row) => !row.id)) : named;
    const compatible = candidates.filter(
      (row) =>
        (!row.artist || !play.artist || keyText(row.artist) === keyText(play.artist)) &&
        (!row.album || !play.album || keyText(row.album) === keyText(play.album))
    );
    const time = play.startAt ?? play.occurredAt;
    const timed =
      time && play.recordTypeKey === 'music_track_play'
        ? (byDayTitle.get(JSON.stringify([time.slice(0, 10), keyText(play.title)])) ?? []).filter(
            (row) =>
              (!id || !row.id || id === row.id) &&
              (!play.artist || !row.artist || keyText(play.artist) === keyText(row.artist)) &&
              (!play.album || !row.album || keyText(play.album) === keyText(row.album)) &&
              (!row.hours.length || row.hours.includes(Number(time.slice(11, 13))))
          )
        : [];
    const matchedIds = new Set(timed.map((row) => row.id).filter(Boolean));
    const matches = hasExactId
      ? compatible
      : timed.length
        ? [...timed, ...compatible.filter((row) => row.id && matchedIds.has(row.id))]
        : compatible;
    const fill = (field: 'artist' | 'album' | 'title') => {
      const values = matches.flatMap((row) =>
        row[field] && !(field === 'title' && row.title === row.id) ? [row[field]] : []
      );
      return new Set(values.map(keyText)).size === 1 ? values[0] : null;
    };
    const artist = play.artist ?? fill('artist');
    const album = play.album ?? fill('album');
    const title =
      play.title === 'Unidentified Apple Music play' || play.title === id
        ? (fill('title') ?? play.title)
        : play.title;
    if (artist === play.artist && album === play.album && title === play.title) return witness;
    const evidence = matches.filter(
      (row) =>
        (title !== play.title && keyText(title) === keyText(row.title)) ||
        (artist !== play.artist && row.artist && keyText(row.artist) === keyText(artist ?? '')) ||
        (album !== play.album && row.album && keyText(row.album) === keyText(album ?? ''))
    );
    return {
      observation: { ...play, title, artist, album },
      paths: [...new Set([...witness.paths, ...evidence.map((row) => row.path)])],
    };
  };
}
