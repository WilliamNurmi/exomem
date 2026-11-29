import { parse } from 'csv-parse/sync';
import { z } from 'zod';

const scrobble = z.object({
  artist: z.string().trim().min(1),
  track: z.string().trim().min(1),
  album: z.string().nullish(),
  albumId: z.union([z.number(), z.string()]).nullish(),
  date: z.number().int().nonnegative().max(8640000000000000),
});
const dataset = z.object({ username: z.string().trim().min(1), scrobbles: z.array(scrobble) });
export type Scrobble = z.infer<typeof scrobble>;

export function readScrobbles(content: string, csv: boolean) {
  if (!csv) return dataset.parse(JSON.parse(content.replace(/^\uFEFF/u, '')) as unknown);
  const [header, ...rows] = parse(content, {
    bom: true,
    delimiter: ';',
    skip_empty_lines: true,
  });
  if (!content.trim()) throw new Error('Empty Last.fm Stats CSV. Include the header.');
  const match = /^Date#(.+)$/iu.exec(header[header.length - 1]);
  if (
    !match ||
    !['Artist;Album;AlbumId;Track', 'Artist;Album;Track'].includes(header.slice(0, -1).join(';'))
  ) {
    throw new Error(
      'Expected a Last.fm Stats CSV header with Date#username. Download the JSON or CSV dataset from Last.fm Stats.'
    );
  }
  return dataset.parse({
    username: match[1],
    scrobbles: rows.map((row) => {
      const date = row[row.length - 1];
      if (!/^\d+$/u.test(date))
        throw new Error(
          'Invalid Last.fm Stats timestamp. Supply the original export with millisecond dates.'
        );
      return {
        artist: row[0],
        album: row[1],
        track: row[row.length - 2],
        albumId: row.length === 5 ? row[2] : null,
        date: Number(date),
      };
    }),
  });
}
