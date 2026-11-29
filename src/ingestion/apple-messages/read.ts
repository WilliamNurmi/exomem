import { posix } from 'node:path';
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import { groupByToMap } from '../engine/grouping';
import { senderMemberships } from '../chat-history/types';
import { appleDateToUnixMs, decodeAttributedBody } from './body';
import type { Snapshot } from './snapshot';

export const MESSAGE = 'apple_message';
export const CHAT_SOURCE = {
  eventTypes: [MESSAGE],
  owner: 'apple_messages:self',
  transcript: 'apple_messages_chat_transcript',
  normalizationVersion: 'apple_messages_v1',
} as const;
const UNASSIGNED = 'apple_messages:unassigned';
type Row = Readonly<Record<string, SQLOutputValue | undefined>>;
const query = (db: DatabaseSync, sql: string): Row[] => {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  return statement.all();
};
const string = (v: SQLOutputValue | undefined) =>
  typeof v === 'string' && v.length ? v.split(String.fromCharCode(0)).join('\uFFFD') : undefined;
const required = (value: SQLOutputValue | undefined, name: string) => {
  const result = string(value);
  if (!result) throw new Error('Missing ' + name + ' in Apple Messages snapshot.');
  return result;
};
const date = (value: SQLOutputValue | undefined) => {
  if (typeof value === 'number' && !Number.isInteger(value)) {
    return new Date(Date.UTC(2001, 0, 1) + Math.round(value * 1000));
  }
  return typeof value === 'bigint' || typeof value === 'number'
    ? new Date(appleDateToUnixMs(BigInt(value)))
    : null;
};

const jsonRow = (row: Row) =>
  Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      value instanceof Uint8Array
        ? Buffer.from(value).toString('base64')
        : typeof value === 'bigint'
          ? value.toString()
          : typeof value === 'string'
            ? (string(value) ?? '')
            : value,
    ])
  );
const associationTarget = (value?: string) => value?.replace(/^(?:[a-z]+:\d+\/|bp:)/iu, '');
const tapbacks: readonly (string | undefined)[] = [
  'love',
  'like',
  'dislike',
  'laugh',
  'emphasis',
  'question',
  'emoji',
  'sticker',
];
const reaction = (row: Row) => {
  const type = Number(row.associated_message_type);
  if (type < 2000 || type >= 4000 || !Number.isFinite(type)) return undefined;
  return {
    action: type >= 3000 ? 'remove' : 'add',
    type,
    name: string(row.associated_message_emoji) ?? tapbacks[type % 1000] ?? 'reaction',
  };
};
export const RELATIONS = ['reply_to', 'thread_root', 'reaction_to', 'apple_message_association'];
const references = (row: Row) => {
  const associated = string(row.associated_message_guid);
  return [
    { key: 'reply_to', guid: string(row.reply_to_guid) },
    { key: 'thread_root', guid: string(row.thread_originator_guid) },
    { key: reaction(row) ? 'reaction_to' : 'apple_message_association', guid: associated },
  ].flatMap(({ key, guid }) => {
    const target = associationTarget(guid);
    return target && guid ? [{ key, target, nativeTarget: guid }] : [];
  });
};

const attachmentRows = (db: DatabaseSync, tables: ReadonlySet<string>) => {
  if (!tables.has('attachment') && !tables.has('message_attachment_join')) return [];
  return query(
    db,
    'SELECT a.*, j.message_id AS linked_message FROM message_attachment_join j JOIN attachment a ON a.ROWID=j.attachment_id ORDER BY j.message_id, a.ROWID'
  ).map((row) => ({
    message: String(row.linked_message),
    guid: required(row.guid, 'attachment GUID'),
    filename: string(row.filename) ?? null,
    name: posix.basename(string(row.transfer_name) ?? string(row.filename) ?? '') || null,
    mime: string(row.mime_type) ?? null,
    uti: string(row.uti) ?? null,
    declaredSize:
      row.total_bytes === null || row.total_bytes === undefined ? null : Number(row.total_bytes),
    sticker: Number(row.is_sticker) === 1,
  }));
};
export type Attachment = ReturnType<typeof attachmentRows>[number];
const cleanBody = (v?: string) =>
  v
    ?.replace(/\ufffc/gu, '')
    .split(String.fromCharCode(0))
    .join('\uFFFD')
    .trim() || undefined;
const messageEvent = (
  row: Row,
  chats: readonly string[],
  attachments: readonly Attachment[],
  handles: ReadonlyMap<string, string>,
  inventory: Snapshot['inventory']
) => {
  const id = required(row.guid, 'message GUID');
  const attributedBody = row.attributedBody instanceof Uint8Array ? row.attributedBody : null;
  const body = cleanBody(string(row.text)) ?? cleanBody(decodeAttributedBody(attributedBody));
  const tapback = reaction(row);
  const subject = string(row.subject);
  const summary = [subject, body].filter(Boolean).join('\n');
  const text =
    summary ||
    (tapback
      ? `[${tapback.action === 'remove' ? 'Removed reaction' : 'Reaction'}: ${tapback.name}]`
      : attachments.length
        ? attachments.map((a) => `[Attachment: ${a.name ?? a.mime ?? 'unavailable'}]`).join(' ')
        : Number(row.date_retracted) > 0
          ? '[Unsent message]'
          : '[Message event]');
  return {
    id,
    kind: MESSAGE,
    chat: chats[0] ?? UNASSIGNED,
    chats,
    at: date(row.date),
    sender: Number(row.is_from_me) === 1 ? CHAT_SOURCE.owner : handles.get(String(row.handle_id)),
    text,
    body,
    subject,
    tapback,
    attachments,
    references: references(row),
    revisions: (inventory?.edits?.[id] ?? []).map((revision) => ({
      part: revision.part,
      at:
        revision.seconds === null
          ? null
          : new Date(Date.UTC(2001, 0, 1) + revision.seconds * 1000).toISOString(),
      body: cleanBody(decodeAttributedBody(Buffer.from(revision.body, 'base64'))) ?? null,
    })),
    editedAt: Number(row.date_edited) ? date(row.date_edited)?.toISOString() : null,
    retractedAt: Number(row.date_retracted) ? date(row.date_retracted)?.toISOString() : null,
    unreadableBody: Boolean(
      attributedBody &&
        !summary &&
        !attachments.length &&
        !tapback &&
        !decodeAttributedBody(attributedBody)
    ),
    raw: jsonRow(row),
  };
};

export const readAppleHistory = (snapshot: Pick<Snapshot, 'path' | 'labels' | 'inventory'>) => {
  const db = new DatabaseSync(snapshot.path, { readOnly: true });
  try {
    db.exec('BEGIN');
    const tables = new Set(
      query(db, "SELECT name FROM sqlite_master WHERE type='table'").map((r) => String(r.name))
    );
    const handles = new Map(
      query(db, 'SELECT ROWID AS row_id,id FROM handle').flatMap((r) =>
        string(r.id) ? [[String(r.row_id), String(r.id)] as const] : []
      )
    );
    const chatRows = query(db, 'SELECT ROWID AS row_id,* FROM chat ORDER BY guid');
    const chatByRow = new Map(
      chatRows.map((r) => [String(r.row_id), required(r.guid, 'chat GUID')])
    );
    const joins = query(
      db,
      'SELECT DISTINCT chat_id,message_id FROM chat_message_join ORDER BY message_id,chat_id'
    ).map((r) => ({ message: String(r.message_id), chat: chatByRow.get(String(r.chat_id)) }));
    const chatsByMessage = groupByToMap(joins, (r) => r.message);
    const attachments = groupByToMap(attachmentRows(db, tables), (a) => a.message);
    const events = query(db, 'SELECT ROWID AS row_id,* FROM message ORDER BY date,ROWID').map(
      (r) => {
        const rowId = String(r.row_id);
        return messageEvent(
          r,
          (chatsByMessage.get(rowId) ?? []).flatMap((j) => j.chat ?? []).sort(),
          attachments.get(rowId) ?? [],
          handles,
          snapshot.inventory
        );
      }
    );
    if (new Set(events.map((e) => e.id)).size !== events.length)
      throw new Error(
        'Duplicate native message GUIDs in the snapshot. Inspect the source before importing.'
      );
    const joinedMembers = tables.has('chat_handle_join')
      ? query(db, 'SELECT chat_id,handle_id FROM chat_handle_join').flatMap((r) => {
          const chat = chatByRow.get(String(r.chat_id)),
            handle = handles.get(String(r.handle_id));
          return chat && handle ? [{ chat, handle }] : [];
        })
      : [];
    const members = [
      ...joinedMembers,
      ...events.filter((e) => e.sender !== CHAT_SOURCE.owner).flatMap(senderMemberships),
    ];
    const membersByChat = groupByToMap(members, (m) => m.chat);
    const chats = chatRows.map((r) => {
      const key = required(r.guid, 'chat GUID');
      const names = [
        ...new Set(
          (membersByChat.get(key) ?? []).map((m) => snapshot.labels.get(m.handle) ?? m.handle)
        ),
      ].sort();
      return {
        key,
        title: string(r.display_name) ?? (names.join(', ') || string(r.chat_identifier) || key),
      };
    });
    return {
      labels: snapshot.labels,
      events,
      members,
      chats: events.some((e) => e.chat === UNASSIGNED)
        ? [...chats, { key: UNASSIGNED, title: 'Unassigned messages' }]
        : chats,
    };
  } finally {
    db.close();
  }
};
export type History = ReturnType<typeof readAppleHistory>;
