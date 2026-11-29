import { z } from 'zod';

export const recordTypes = [
  'music_track_play',
  'podcast_episode_play',
  'audiobook_chapter_play',
  'spotify_unidentified_play',
] as const;
type RecordType = (typeof recordTypes)[number];
export type Family = 'audio' | 'video' | 'music' | 'podcast' | 'basic';

export function historyFamily(name: string): Family | undefined {
  if (/^Streaming_History_Audio_.*\.json$/iu.test(name) || /^endsong_\d+\.json$/iu.test(name))
    return 'audio';
  if (/^Streaming_History_Video_.*\.json$/iu.test(name)) return 'video';
  if (/^StreamingHistory_music_\d+\.json$/iu.test(name)) return 'music';
  if (/^StreamingHistory_podcast_\d+\.json$/iu.test(name)) return 'podcast';
  if (/^StreamingHistory\d+\.json$/iu.test(name)) return 'basic';
  return undefined;
}

const text = z.string().nullish();
const flag = z.boolean().nullish();
const duration = z.number().int().nonnegative().max(2147483647);
const extended = z.object({
  ts: z.iso.datetime({ offset: true }),
  ms_played: duration,
  username: text,
  spotify_track_uri: text,
  master_metadata_track_name: text,
  master_metadata_album_artist_name: text,
  master_metadata_album_album_name: text,
  spotify_episode_uri: text,
  episode_name: text,
  episode_show_name: text,
  audiobook_chapter_uri: text,
  audiobook_chapter_title: text,
  audiobook_title: text,
  audiobook_uri: text,
  skipped: flag,
  shuffle: flag,
  offline: flag,
  incognito_mode: flag,
  reason_start: text,
  reason_end: text,
});
const basic = z.object({
  endTime: z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d$/u),
  msPlayed: duration,
  trackName: text,
  artistName: text,
  episodeName: text,
  podcastName: text,
});

export interface Playback {
  readonly type: RecordType;
  readonly end: string;
  readonly duration: number;
  readonly precision: 'minute' | 'instant';
  readonly title: string | null;
  readonly creator: string | null;
  readonly album: string | null;
  readonly uri: string | null;
  readonly medium: 'audio' | 'video' | null;
  readonly attributes: Readonly<Partial<Record<string, string | boolean>>>;
}

const audioItem = (
  row: z.infer<typeof extended>
): Pick<Playback, 'type' | 'title' | 'creator' | 'album' | 'uri'> => {
  if (
    row.audiobook_chapter_uri ||
    row.audiobook_chapter_title ||
    row.audiobook_title ||
    row.audiobook_uri
  ) {
    return {
      type: 'audiobook_chapter_play',
      title: row.audiobook_chapter_title ?? null,
      creator: null,
      album: row.audiobook_title ?? null,
      uri: row.audiobook_chapter_uri ?? null,
    };
  }
  if (row.spotify_episode_uri || row.episode_name || row.episode_show_name) {
    return {
      type: 'podcast_episode_play',
      title: row.episode_name ?? null,
      creator: row.episode_show_name ?? null,
      album: null,
      uri: row.spotify_episode_uri ?? null,
    };
  }
  return {
    type:
      row.spotify_track_uri ||
      row.master_metadata_track_name ||
      row.master_metadata_album_artist_name
        ? 'music_track_play'
        : 'spotify_unidentified_play',
    title: row.master_metadata_track_name ?? null,
    creator: row.master_metadata_album_artist_name ?? null,
    album: row.master_metadata_album_album_name ?? null,
    uri: row.spotify_track_uri ?? null,
  };
};

function parsePlayback(
  value: unknown,
  family: Family
): { play: Playback; username?: string | null } {
  if (family === 'audio' || family === 'video') {
    const row = extended.parse(value);
    const { skipped, shuffle, offline, incognito_mode, reason_start, reason_end, audiobook_uri } =
      row;
    const attributes = Object.fromEntries(
      Object.entries({
        skipped,
        shuffle,
        offline,
        incognito_mode,
        reason_start,
        reason_end,
        audiobook_uri,
      }).filter((entry): entry is [string, string | boolean] => entry[1] != null)
    );
    return {
      username: row.username,
      play: {
        ...audioItem(row),
        precision: 'instant',
        end: new Date(row.ts).toISOString(),
        duration: row.ms_played,
        medium: family,
        attributes,
      },
    };
  }
  const row = basic.parse(value);
  const episode = family === 'podcast' || (family === 'basic' && row.episodeName != null);
  const title = episode ? row.episodeName : row.trackName;
  const creator = episode ? row.podcastName : row.artistName;
  if (title === undefined && creator === undefined)
    throw new Error('Missing item fields for this history family.');
  const utc = row.endTime.replace(' ', 'T') + ':00.000Z';
  if (new Date(utc).toISOString() !== utc) throw new Error('Invalid UTC endTime.');
  return {
    play: {
      type: episode ? 'podcast_episode_play' : 'music_track_play',
      end: utc,
      duration: row.msPlayed,
      precision: 'minute',
      title: title ?? null,
      creator: creator ?? null,
      uri: null,
      album: null,
      medium: null,
      attributes: {},
    },
  };
}

function parseJson(content: string, name: string): unknown {
  try {
    return JSON.parse(content.replace(/^\uFEFF/u, '')) as unknown;
  } catch {
    throw new Error(`Invalid JSON in ${name}. Supply the original Spotify history file.`);
  }
}

export function readHistory(content: string, family: Family, memberName: string) {
  const rows: unknown = parseJson(content, memberName);
  if (!Array.isArray(rows))
    throw new Error(
      `Expected an array in ${memberName}. Supply a Spotify streaming history JSON file.`
    );
  return rows.map((row: unknown, index) => {
    try {
      return parsePlayback(row, family);
    } catch (error) {
      const field =
        error instanceof z.ZodError ? error.issues[0]?.path.join('.') : 'playback fields';
      throw new Error(
        `Invalid ${field} in ${memberName} at row ${String(index + 1)}. Check the original Spotify download.`
      );
    }
  });
}
