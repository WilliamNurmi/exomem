import { basename } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { resolveExportFiles } from './files';
import { ChatExportConversation, ChatExportLoadOptions, ChatExportMessage } from './types';

// Apple Messages has no export; the source is a copy of ~/Library/Messages/chat.db.
// Senders are handles (phone numbers or email addresses): the database holds no
// contact names.
const DATABASE_FILE_NAME = 'chat.db';
const APPLE_EPOCH_OFFSET_MS = Date.UTC(2001, 0, 1);
// message.date is seconds since 2001 on old macOS and nanoseconds since High Sierra.
const NANOSECOND_DATE_THRESHOLD = 1_000_000_000_000n;
const DEFAULT_OWNER_NAME = 'Me';
const UNKNOWN_HANDLE_NAME = 'Unknown sender';

const MESSAGE_QUERY = `
  SELECT
    c.guid AS chat_guid,
    c.display_name AS display_name,
    c.chat_identifier AS chat_identifier,
    m.text AS text,
    m.attributedBody AS attributed_body,
    m.date AS date,
    m.is_from_me AS is_from_me,
    h.id AS handle
  FROM chat c
  JOIN chat_message_join cmj ON cmj.chat_id = c.ROWID
  JOIN message m ON m.ROWID = cmj.message_id
  LEFT JOIN handle h ON h.ROWID = m.handle_id
  ORDER BY c.ROWID, m.date, m.ROWID
`;

interface MessageRow {
  readonly chat_guid: string;
  readonly display_name: string | null;
  readonly chat_identifier: string | null;
  readonly text: string | null;
  readonly attributed_body: Uint8Array | null;
  readonly date: bigint;
  readonly is_from_me: bigint;
  readonly handle: string | null;
}

export const loadAppleMessagesConversations = async (
  options: ChatExportLoadOptions,
): Promise<readonly ChatExportConversation[]> => {
  const files = await resolveExportFiles(
    options.exportPath,
    (filePath) => basename(filePath) === DATABASE_FILE_NAME,
    'expected a copy of ~/Library/Messages/chat.db',
  );

  return files.flatMap((filePath) =>
    readAppleMessagesDatabase(filePath, options.primaryUserName ?? DEFAULT_OWNER_NAME),
  );
};

export const readAppleMessagesDatabase = (
  databasePath: string,
  ownerName: string,
): readonly ChatExportConversation[] => {
  const database = new DatabaseSync(databasePath, { readOnly: true });

  try {
    const statement = database.prepare(MESSAGE_QUERY);

    statement.setReadBigInts(true);

    const rows = statement.all() as unknown as readonly MessageRow[];
    const rowsByChat = rows.reduce<Map<string, readonly MessageRow[]>>(
      (grouped, row) => grouped.set(row.chat_guid, [...(grouped.get(row.chat_guid) ?? []), row]),
      new Map(),
    );

    return [...rowsByChat.entries()].flatMap(([chatGuid, chatRows]) =>
      toConversation(chatGuid, chatRows, databasePath, ownerName),
    );
  } finally {
    database.close();
  }
};

const toConversation = (
  chatGuid: string,
  rows: readonly MessageRow[],
  sourcePath: string,
  ownerName: string,
): readonly ChatExportConversation[] => {
  const messages = rows.flatMap((row) => toMessage(row, ownerName));

  if (messages.length === 0) {
    return [];
  }

  const participantNames = [...new Set(messages.map((message) => message.senderName))];
  const otherNames = participantNames.filter((name) => name !== ownerName);
  const displayName = rows[0].display_name?.trim() ?? '';

  return [
    {
      chatKey: chatGuid,
      title:
        displayName.length > 0
          ? displayName
          : otherNames.length > 0
            ? otherNames.join(', ')
            : (rows[0].chat_identifier ?? chatGuid),
      sourcePath,
      participantNames,
      messages,
    },
  ];
};

const toMessage = (row: MessageRow, ownerName: string): readonly ChatExportMessage[] => {
  const text = (row.text ?? decodeAttributedBody(row.attributed_body) ?? '').replace(/\ufffc/gu, '').trim();

  if (text.length === 0) {
    return [];
  }

  return [
    {
      senderName: row.is_from_me === 1n ? ownerName : (row.handle ?? UNKNOWN_HANDLE_NAME),
      timestampMs: appleDateToUnixMs(row.date),
      text,
    },
  ];
};

export const appleDateToUnixMs = (appleDate: bigint): number =>
  APPLE_EPOCH_OFFSET_MS +
  (appleDate > NANOSECOND_DATE_THRESHOLD ? Number(appleDate / 1_000_000n) : Number(appleDate) * 1000);

// Since macOS Ventura most rows keep their text only in attributedBody, an
// NSAttributedString typedstream: "NSString", a short preamble ending in '+',
// a length (one byte, or 0x81 + uint16 LE, or 0x82 + uint32 LE), then UTF-8.
const NS_STRING_MARKER = Buffer.from('NSString');
const PREAMBLE_END_BYTE = 0x2b;
const PREAMBLE_SEARCH_BYTES = 12;
const UINT16_LENGTH_MARKER = 0x81;
const UINT32_LENGTH_MARKER = 0x82;

export const decodeAttributedBody = (attributedBody: Uint8Array | null): string | undefined => {
  if (attributedBody === null) {
    return undefined;
  }

  const buffer = Buffer.from(attributedBody);
  const markerIndex = buffer.indexOf(NS_STRING_MARKER);

  if (markerIndex < 0) {
    return undefined;
  }

  const searchStart = markerIndex + NS_STRING_MARKER.length;
  const preambleEnd = buffer.subarray(searchStart, searchStart + PREAMBLE_SEARCH_BYTES).indexOf(PREAMBLE_END_BYTE);

  if (preambleEnd < 0) {
    return undefined;
  }

  const lengthIndex = searchStart + preambleEnd + 1;
  const lengthByte = buffer.readUInt8(lengthIndex);
  const [length, textStart] =
    lengthByte === UINT16_LENGTH_MARKER
      ? [buffer.readUInt16LE(lengthIndex + 1), lengthIndex + 3]
      : lengthByte === UINT32_LENGTH_MARKER
        ? [buffer.readUInt32LE(lengthIndex + 1), lengthIndex + 5]
        : [lengthByte, lengthIndex + 1];

  return buffer.subarray(textStart, textStart + length).toString('utf8');
};
