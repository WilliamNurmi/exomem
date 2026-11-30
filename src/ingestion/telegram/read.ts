import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { groupByToMap } from '../engine/grouping';

import { sha256Hex } from '../shared/hash';
import { parseNaiveWallTime, zonedWallTimeToUtc } from '../shared/zoned-time';

export const MESSAGE = 'telegram_message';
export const TRANSCRIPT = 'telegram_chat_transcript';
export const NORMALIZATION_VERSION = 'telegram_v2';
export type Fields = Readonly<Record<string, unknown>>;
export const fields = (value: unknown): Fields =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : {};
export const label = (value: unknown) =>
  typeof value === 'string' && value.trim() ? value : undefined;
const nativeId = (value: unknown) =>
  (typeof value === 'string' && /^-?\d+$/u.test(value)) ||
  (typeof value === 'number' && Number.isSafeInteger(value))
    ? String(value)
    : undefined;

export function readDate(raw: Fields, key: 'date' | 'edited', timezone: string): Date | undefined {
  const unix = nativeId(raw[key + '_unixtime']);
  const iso = label(raw[key]);
  const wall = iso && parseNaiveWallTime(iso);
  const value =
    unix !== undefined
      ? new Date(Number(unix) * 1000)
      : wall
        ? zonedWallTimeToUtc(wall, timezone)
        : iso && /(?:Z|[+-]\d\d:\d\d)$/iu.test(iso)
          ? new Date(iso)
          : undefined;
  return value && Number.isFinite(value.getTime()) ? value : undefined;
}

const flattenText = (text: unknown): string => {
  if (typeof text === 'string') return text;
  if (text == null) return '';
  if (!Array.isArray(text))
    throw new Error('Invalid Telegram message text. Select a Desktop JSON export.');
  return text
    .map((part: unknown) => {
      const value = typeof part === 'string' ? part : fields(part).text;
      if (typeof value !== 'string') throw new Error('Invalid text entity in Telegram export.');
      return value;
    })
    .join('');
};

const chatKey = (raw: Fields) => {
  const id = nativeId(raw.id);
  if (!id) throw new Error('A Telegram chat is missing a numeric ID.');
  const type = label(raw.type) ?? 'unknown';
  if (type.endsWith('channel') || type.endsWith('supergroup')) return 'channel' + id;
  if (type.endsWith('group')) return 'chat' + id;
  if (
    ['personal_chat', 'bot_chat', 'saved_messages', 'replies', 'verification_codes'].includes(type)
  )
    return 'user' + id;
  return type + ':' + id;
};

function richText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(richText).join('');
  const node = fields(value);
  return node.text !== undefined ? richText(node.text) : (label(node.source) ?? '');
}

// The Desktop writer nests blocks in lists, table cells, covers and related articles.
function richBlocks(
  value: unknown,
  path = 'rich_message'
): readonly { node: Fields; path: string }[] {
  if (Array.isArray(value))
    return value.flatMap((item, index) => richBlocks(item, path + '/' + index));
  if (!value || typeof value !== 'object') return [];
  const node = fields(value);
  return [
    { node, path },
    ...['blocks', 'block', 'items', 'rows', 'cells', 'caption', 'articles', 'buttons'].flatMap(
      (key) => richBlocks(node[key], path + '/' + key)
    ),
  ];
}

function richBlockText(value: unknown): string {
  return richBlocks(value)
    .flatMap(({ node }) =>
      ['title', 'text', 'author', 'formula', 'credit', 'description'].map((key) =>
        richText(node[key])
      )
    )
    .filter(Boolean)
    .join('\n');
}

function renderedBody(raw: Fields, body: string): string {
  if (body) return body;
  if (raw.type === 'unsupported') return '[Unsupported message]';
  if (raw.action)
    return [
      label(raw.action)?.replace(/_/gu, ' '),
      label(raw.title),
      label(raw.information_text),
      ...(Array.isArray(raw.members) ? raw.members.map(label) : []),
      label(raw.discard_reason),
      typeof raw.duration_seconds === 'number' ? raw.duration_seconds + ' s' : undefined,
    ]
      .filter(Boolean)
      .join(' · ');
  if (raw.poll)
    return [
      fields(raw.poll).question,
      ...(Array.isArray(fields(raw.poll).answers)
        ? (fields(raw.poll).answers as unknown[]).map((a) => fields(a).text)
        : []),
    ]
      .map(flattenText)
      .filter(Boolean)
      .join('\n');
  if (raw.photo) return '[Photo]';
  if (raw.file || raw.media_type)
    return [
      label(raw.media_type)?.replace(/_/gu, ' ') ?? 'File',
      label(raw.file_name) && basename(String(raw.file_name)),
    ]
      .filter(Boolean)
      .join(' · ');
  if (raw.location_information)
    return [label(raw.place_name), label(raw.address)].filter(Boolean).join(' · ') || '[Location]';
  if (raw.game_title)
    return [label(raw.game_title), label(raw.game_description)].filter(Boolean).join(' · ');
  if (raw.contact_information) return '[Contact]';
  return '';
}

export function readEvent(value: unknown, chat: string, locator: string, timezone: string) {
  const raw = fields(value);
  const number = nativeId(raw.id);
  const at = readDate(raw, 'date', timezone);
  if (!number || (!at && raw.type !== 'unsupported') || !label(raw.type))
    throw new Error('Invalid Telegram message ID, type or date at ' + locator);
  const body = raw.rich_message
    ? richBlockText(raw.rich_message)
    : flattenText(raw.text ?? raw.text_entities);
  const sender = label(raw.from_id) ?? label(raw.actor_id);
  const name = label(raw.from) ?? label(raw.actor);
  const targetNumber = nativeId(
    raw.reply_to_message_id ?? (raw.action === 'pin_message' ? raw.message_id : undefined)
  );
  const targetChat = raw.reply_to_peer_id === undefined ? chat : label(raw.reply_to_peer_id);
  const reference =
    targetNumber && targetChat
      ? {
          target: targetChat + '/' + targetNumber,
          kind: raw.action === 'pin_message' ? 'pins' : 'reply_to',
        }
      : undefined;
  return {
    id: chat + '/' + number,
    number,
    kind: MESSAGE,
    chat,
    sender,
    name,
    at: at ?? null,
    body,
    text: renderedBody(raw, body),
    editedAt: readDate(raw, 'edited', timezone),
    reference,
    locator,
    raw,
  };
}
export type TelegramEvent = ReturnType<typeof readEvent>;

const accountChats = (root: Fields, key: string) => {
  if (!(key in root)) return [];
  const list = fields(root[key]).list;
  if (!Array.isArray(list)) throw new Error('Expected a Telegram chat list under ' + key);
  return list.map((value: unknown, index) => ({
    raw: fields(value),
    locator: '/' + key + '/list/' + index,
    left: key === 'left_chats',
  }));
};

export function parseTelegramHistory(json: string, timezone: string) {
  const root = fields(JSON.parse(json));
  const rows = Array.isArray(root.messages)
    ? [{ raw: root, locator: '', left: false }]
    : [...accountChats(root, 'chats'), ...accountChats(root, 'left_chats')];
  if (!rows.length && !('chats' in root || 'left_chats' in root))
    throw new Error('Select a Telegram Desktop JSON export that includes chats.');
  const duplicateLocators = new Map<string, string[]>();
  const chats = [...groupByToMap(rows, (row) => chatKey(row.raw))].map(([key, entries]) => {
    const { raw, left } = entries.find((entry) => !entry.left) ?? entries[0];
    const title =
      label(raw.name) ??
      (raw.type === 'saved_messages'
        ? 'Saved Messages'
        : (label(raw.type)?.replace(/_/gu, ' ') ?? 'Unnamed chat'));
    const messages = new Map<string, TelegramEvent>();
    entries.forEach(({ raw: dialog, locator }) => {
      if (!Array.isArray(dialog.messages))
        throw new Error('Expected Telegram messages at ' + locator);
      dialog.messages.forEach((value: unknown, index) => {
        const event = readEvent(value, key, locator + '/messages/' + index, timezone);
        const first = messages.get(event.id);
        if (!first) {
          messages.set(event.id, event);
          return;
        }
        if (!isDeepStrictEqual(first.raw, event.raw))
          throw new Error(
            'Conflicting Telegram message objects at ' +
              first.locator +
              ' and ' +
              event.locator +
              '. Select an intact Desktop export.'
          );
        duplicateLocators.set(event.id, [
          ...(duplicateLocators.get(event.id) ?? [first.locator]),
          event.locator,
        ]);
      });
    });
    return {
      key,
      title,
      suppliedTitle: label(raw.name),
      type: label(raw.type),
      left,
      events: [...messages.values()],
    };
  });
  const events = chats.flatMap((chat) => chat.events);
  const duplicateRows = [...duplicateLocators.values()].reduce(
    (count, locators) => count + locators.length - 1,
    0
  );
  const info = fields(root.personal_information);
  const ownerId = nativeId(info.user_id);
  const owner = ownerId
    ? 'user' + ownerId
    : chats.find((chat) => chat.type === 'saved_messages')?.key;
  const ownerName =
    [label(info.first_name), label(info.last_name)].filter(Boolean).join(' ') || undefined;
  const labels = new Map([
    ...chats.flatMap((c) =>
      c.suppliedTitle && (c.type === 'personal_chat' || c.type === 'bot_chat')
        ? [[c.key, c.suppliedTitle] as const]
        : []
    ),
    ...events.flatMap((e) => (e.sender && e.name ? [[e.sender, e.name] as const] : [])),
    ...(owner && ownerName ? [[owner, ownerName] as const] : []),
  ]);
  const members = chats
    .filter((c) => c.type === 'personal_chat' || c.type === 'bot_chat')
    .map((c) => ({ chat: c.key, handle: c.key }));
  return { chats, events, labels, members, owner, ownerName, duplicateLocators, duplicateRows };
}
export type TelegramHistory = ReturnType<typeof parseTelegramHistory>;

async function findSnapshotFiles(path: string): Promise<string[]> {
  const info = await stat(path);
  if (info.isFile()) return basename(path) === 'result.json' ? [path] : [];
  if (!info.isDirectory()) return [];
  const entries = await readdir(path, { withFileTypes: true });
  // A chat can contain an attachment named result.json. The export manifest bounds discovery.
  if (entries.some((e) => e.name === 'result.json' && e.isFile()))
    return [join(path, 'result.json')];
  const nested = await Promise.all(
    entries.filter((e) => e.isDirectory()).map((e) => findSnapshotFiles(join(path, e.name)))
  );
  return nested.flat();
}

export async function readTelegramSnapshot(input: string, timezone: string) {
  const candidates = await findSnapshotFiles(resolve(input));
  if (!candidates.length)
    throw new Error('No result.json found. Select a Telegram Desktop JSON export directory.');
  if (candidates.length !== 1)
    throw new Error(
      'Multiple Telegram exports found. Select one with --source-dir and import oldest first.'
    );
  const path = await realpath(candidates[0]);
  const json = await readFile(path, 'utf8');
  return {
    path,
    root: dirname(path),
    checksum: sha256Hex(json),
    size: Buffer.byteLength(json),
    history: parseTelegramHistory(json, timezone),
  };
}
