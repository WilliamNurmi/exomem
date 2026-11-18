import { readFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';

import { NaiveWallTime, zonedWallTimeToUtc } from '../shared/zoned-time';

import { resolveExportFiles } from './files';
import { ChatExportConversation, ChatExportLoadOptions, ChatExportMessage } from './types';

// WhatsApp's in-app "Export chat" writes one text file per chat:
//   iOS:     [12/04/2026, 14:03:22] Maya Lindqvist: See you there
//   Android: 12/04/2026, 14:03 - Maya Lindqvist: See you there
// Lines without that prefix continue the previous message.
const DATE_PART = String.raw`(\d{1,4})[./-](\d{1,2})[./-](\d{2,4})`;
const TIME_PART = String.raw`(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:\s?([AaPp])\.?\s?[Mm]\.?)?`;
const IOS_LINE_PATTERN = new RegExp(String.raw`^\[${DATE_PART},? ${TIME_PART}\] (.*)$`, 'u');
const ANDROID_LINE_PATTERN = new RegExp(String.raw`^${DATE_PART},? ${TIME_PART} - (.*)$`, 'u');
const DIRECTION_MARKS_PATTERN = /[\u200e\u200f\u202a-\u202e]/gu;
const OMITTED_MEDIA_PATTERN = /^(<[^>]*omitted>|\S+ omitted|<attached: [^>]+>)$/iu;
// iOS posts this banner as a message from the chat itself.
const ENCRYPTION_NOTICE_PATTERN = /^Messages and calls are end-to-end encrypted/iu;
const TITLE_PREFIX_PATTERN = /^WhatsApp Chat (with|-) /iu;
const GENERIC_CHAT_FILE_NAME = '_chat.txt';

type DateOrder = 'dmy' | 'mdy' | 'ymd';

interface RawLine {
  readonly dateParts: readonly [number, number, number];
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  readonly meridiem?: 'a' | 'p';
  readonly rest: string;
}

interface RawEntry extends RawLine {
  readonly continuationLines: readonly string[];
}

export const loadWhatsAppConversations = async (
  options: ChatExportLoadOptions,
): Promise<readonly ChatExportConversation[]> => {
  const files = await resolveExportFiles(
    options.exportPath,
    (filePath) => filePath.toLowerCase().endsWith('.txt'),
    'expected WhatsApp "Export chat" .txt files, unzipped',
  );

  return Promise.all(
    files.map(async (filePath) =>
      parseWhatsAppChatText({
        text: await readFile(filePath, 'utf8'),
        title: deriveChatTitle(filePath),
        sourcePath: filePath,
        localTimezone: options.localTimezone,
      }),
    ),
  );
};

export const parseWhatsAppChatText = (input: {
  readonly text: string;
  readonly title: string;
  readonly sourcePath: string;
  readonly localTimezone: string;
}): ChatExportConversation => {
  const entries = groupEntries(stripByteOrderMark(input.text).split(/\r?\n/u));
  const dateOrder = detectDateOrder(entries);
  const messages = entries.flatMap((entry) => toMessage(entry, dateOrder, input.localTimezone));

  if (messages.length === 0) {
    throw new Error(`WhatsApp export "${input.sourcePath}" contains no readable messages.`);
  }

  return {
    chatKey: input.title,
    title: input.title,
    sourcePath: input.sourcePath,
    participantNames: [...new Set(messages.map((message) => message.senderName))],
    messages,
  };
};

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

const stripByteOrderMark = (text: string): string =>
  text.startsWith(BYTE_ORDER_MARK) ? text.slice(BYTE_ORDER_MARK.length) : text;

const deriveChatTitle = (filePath: string): string => {
  const fileName = basename(filePath);
  const rawTitle =
    fileName === GENERIC_CHAT_FILE_NAME ? basename(dirname(filePath)) : fileName.replace(/\.txt$/iu, '');
  const title = rawTitle.replace(TITLE_PREFIX_PATTERN, '').trim();

  if (title.length === 0) {
    throw new Error(`Cannot derive a chat title from WhatsApp export file "${filePath}".`);
  }

  return title;
};

const parseLine = (line: string): RawLine | undefined => {
  const cleaned = line.replace(DIRECTION_MARKS_PATTERN, '');
  const match = cleaned.match(IOS_LINE_PATTERN) ?? cleaned.match(ANDROID_LINE_PATTERN);

  if (match === null) {
    return undefined;
  }

  const meridiem = match[7] as string | undefined;

  return {
    dateParts: [Number(match[1]), Number(match[2]), Number(match[3])],
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: Number((match[6] as string | undefined) ?? '0'),
    meridiem: meridiem === undefined ? undefined : (meridiem.toLowerCase() as 'a' | 'p'),
    rest: match[8],
  };
};

const groupEntries = (lines: readonly string[]): readonly RawEntry[] =>
  lines.reduce<readonly RawEntry[]>((entries, line) => {
    const parsed = parseLine(line);

    if (parsed !== undefined) {
      return [...entries, { ...parsed, continuationLines: [] }];
    }

    if (entries.length === 0) {
      return entries;
    }

    const last = entries[entries.length - 1];

    return [...entries.slice(0, -1), { ...last, continuationLines: [...last.continuationLines, line] }];
  }, []);

const detectDateOrder = (entries: readonly RawEntry[]): DateOrder => {
  if (entries.some((entry) => entry.dateParts[0] > 31)) {
    return 'ymd';
  }

  if (entries.some((entry) => entry.dateParts[1] > 12)) {
    return 'mdy';
  }

  return 'dmy';
};

const toWallTime = (entry: RawEntry, dateOrder: DateOrder): NaiveWallTime => {
  const [first, second, third] = entry.dateParts;
  const [year, month, day] =
    dateOrder === 'ymd' ? [first, second, third] : dateOrder === 'mdy' ? [third, first, second] : [third, second, first];
  const hour =
    entry.meridiem === undefined
      ? entry.hour
      : (entry.hour % 12) + (entry.meridiem === 'p' ? 12 : 0);

  return { year: year < 100 ? 2000 + year : year, month, day, hour, minute: entry.minute, second: entry.second };
};

const toMessage = (
  entry: RawEntry,
  dateOrder: DateOrder,
  localTimezone: string,
): readonly ChatExportMessage[] => {
  const separatorIndex = entry.rest.indexOf(': ');

  // Lines without "Name: " are WhatsApp's own notices (encryption banner, joins).
  if (separatorIndex <= 0) {
    return [];
  }

  const text = [entry.rest.slice(separatorIndex + 2), ...entry.continuationLines]
    .map((line) => line.replace(DIRECTION_MARKS_PATTERN, ''))
    .join('\n')
    .trim();

  if (text.length === 0 || OMITTED_MEDIA_PATTERN.test(text) || ENCRYPTION_NOTICE_PATTERN.test(text)) {
    return [];
  }

  return [
    {
      senderName: entry.rest.slice(0, separatorIndex).trim(),
      timestampMs: zonedWallTimeToUtc(toWallTime(entry, dateOrder), localTimezone).getTime(),
      text,
    },
  ];
};
