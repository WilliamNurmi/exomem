import { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { sha256Hex } from '../shared/hash';
import type { SnapshotFile } from './snapshot';

export type Row = Readonly<Record<string, SQLOutputValue | undefined>>;
export const rows = (
  db: DatabaseSync,
  table: string,
  required: readonly string[],
  optional: readonly string[] = [],
  optionalTable = false
): readonly Row[] => {
  // Table and column identifiers are constants belonging to the supported WhatsApp schemas.
  const columns = new Set(
    db
      .prepare('SELECT name FROM pragma_table_info(?)')
      .all(table)
      .map((row) => row.name)
  );
  if (optionalTable && columns.size === 0) return [];
  if (!required.every((column) => columns.has(column)))
    throw new Error(
      `Unsupported WhatsApp schema in ${table}. Keep the original backup and update the importer.`
    );
  const select = [...required, ...optional.filter((column) => columns.has(column))];
  return db.prepare(`SELECT ${select.join(', ')} FROM ${table}`).all();
};

export const string = (row: Row | undefined, key: string): string | undefined => {
  const value = row?.[key];
  // PostgreSQL text cannot contain U+0000. The raw SQLite snapshot retains the exact bytes.
  return typeof value === 'string' && value.length
    ? value.split(String.fromCharCode(0)).join('\uFFFD')
    : undefined;
};
export const number = (row: Row | undefined, key: string): number | undefined => {
  const value = row?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};
export const appleDate = (seconds: number | undefined): Date | null =>
  seconds === undefined ? null : new Date(Date.UTC(2001, 0, 1) + Math.round(seconds * 1000));

export const OWNER = 'whatsapp:self';
export interface Chat {
  readonly key: string;
  readonly title: string;
}
export interface Member {
  readonly chat: string;
  readonly jid: string;
  readonly active?: number;
}
export interface Event {
  readonly kind: 'whatsapp_message' | 'whatsapp_call' | 'whatsapp_status';
  readonly id: string;
  readonly chat: string;
  readonly sender?: string;
  readonly at: Date | null;
  readonly text: string;
  readonly database: string;
  readonly rowKey: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly attachments: readonly {
    readonly path: string;
    readonly file?: SnapshotFile;
    readonly role: string;
  }[];
  readonly receipt?: ReturnType<typeof import('./message-fields').receiptReactions>;
  readonly targetParts?: readonly string[];
  readonly parent?: string;
}
export const messageId = (chat: string, stanza: string) =>
  sha256Hex(JSON.stringify([chat, stanza]));
export const jidString = (id: string) => (/^\d+$/u.test(id) ? id + '@s.whatsapp.net' : id);
