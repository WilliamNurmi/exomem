import { readFile, realpath, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

import { hashFile } from '../shared/hash';
import { splitIntoBatches } from '../shared/batching';
import { readEmbeddedTranscript } from './movie';
import { MemoTranscript, parseDictationTranscript, parseEmbeddedTranscript } from './transcript';

const libraryRow = z.object({
  ZUNIQUEID: z.string().min(1),
  ZPATH: z.string().nullable(),
  ZDATE: z.number().nullable(),
  ZDURATION: z.number().nonnegative().nullable(),
  ZCUSTOMLABELFORSORTING: z.string().nullable(),
  ZENCRYPTEDTITLE: z.string().nullable(),
  ZCUSTOMLABEL: z.string().nullable(),
});
type LibraryRow = z.infer<typeof libraryRow>;

export interface AppleMemo {
  readonly row: LibraryRow;
  readonly file: string;
  readonly mime: string;
  readonly size: number;
  readonly checksum: string;
  readonly embedded?: MemoTranscript;
  readonly dictation?: MemoTranscript;
}

const readRows = (databasePath: string): readonly LibraryRow[] => {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const columns = new Set(
      db
        .prepare("SELECT name FROM pragma_table_info('ZCLOUDRECORDING')")
        .all()
        .map((row) => row.name)
    );
    const required = ['ZUNIQUEID', 'ZPATH', 'ZDATE', 'ZDURATION', 'ZEVICTIONDATE'];
    if (!required.every((key) => columns.has(key))) {
      throw new Error(
        'Unsupported CloudRecordings.db schema. Supply a macOS Voice Memos Recordings snapshot.'
      );
    }
    const titles = ['ZCUSTOMLABELFORSORTING', 'ZENCRYPTEDTITLE', 'ZCUSTOMLABEL'].map((key) =>
      columns.has(key)
        ? `CASE WHEN typeof(${key}) = 'text' THEN ${key} END AS ${key}`
        : `NULL AS ${key}`
    );
    const rows = db
      .prepare(
        `SELECT ZUNIQUEID, ZPATH, ZDATE, ZDURATION, ${titles.join(', ')}
      FROM ZCLOUDRECORDING WHERE ZEVICTIONDATE IS NULL ORDER BY ZUNIQUEID`
      )
      .all()
      .map((row) => libraryRow.parse(row));
    if (new Set(rows.map((row) => row.ZUNIQUEID)).size !== rows.length) {
      throw new Error(
        'Duplicate Voice Memos recording identifiers. Make a fresh library snapshot.'
      );
    }
    return rows;
  } finally {
    db.close();
  }
};

const containedFile = async (root: string, name: string): Promise<string | undefined> => {
  const candidate = resolve(root, name);
  const withinRoot = (path: string) => {
    const local = relative(root, path);
    if (!local || local === '..' || local.startsWith('..' + sep) || isAbsolute(local)) {
      throw new Error('Voice Memos file points outside the snapshot. Check the export layout.');
    }
  };
  withinRoot(candidate);
  try {
    const physical = await realpath(candidate);
    withinRoot(physical);
    return physical;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
};

const readMemo = async (root: string, row: LibraryRow): Promise<AppleMemo | undefined> => {
  if (!row.ZPATH) return undefined;
  // Absolute device paths identify files copied beside the database on another machine.
  const name = isAbsolute(row.ZPATH) ? basename(row.ZPATH) : row.ZPATH;
  const file = await containedFile(root, name);
  if (!file) return undefined;
  const info = await stat(file);
  if (!info.isFile()) throw new Error('Voice Memos audio path is not a regular file.');
  if (!info.size) return undefined;
  const extension = extname(name).toLowerCase();
  if (extension !== '.m4a' && extension !== '.qta') {
    throw new Error(
      'Unsupported Voice Memos audio format. Supply an original M4A or QTA recording.'
    );
  }
  const checksum = await hashFile(file);
  const embedded = readEmbeddedTranscript(file);
  const sidecar = await containedFile(root, name + '.apple-speech.json');
  return {
    row,
    file,
    checksum,
    size: info.size,
    mime: extension === '.m4a' ? 'audio/mp4' : 'audio/x-quicktime',
    embedded: embedded === undefined ? undefined : parseEmbeddedTranscript(embedded),
    dictation: sidecar
      ? parseDictationTranscript(await readFile(sidecar, 'utf8'), checksum)
      : undefined,
  };
};

export const readVoiceMemosLibrary = async (directory: string) => {
  const root = await realpath(directory);
  const database = await containedFile(root, 'CloudRecordings.db');
  if (!database)
    throw new Error(
      'CloudRecordings.db is missing. Copy the Voice Memos Recordings folder or pass --source-dir.'
    );
  const rows = readRows(database);
  const memos = await splitIntoBatches(rows, 4).reduce(async (previous, batch) => {
    const collected = await previous;
    const entries = await Promise.all(batch.map((row) => readMemo(root, row)));
    return collected.concat(entries.filter((memo): memo is AppleMemo => memo !== undefined));
  }, Promise.resolve<AppleMemo[]>([]));
  return { memos, missingAudioCount: rows.length - memos.length, libraryCount: rows.length };
};
