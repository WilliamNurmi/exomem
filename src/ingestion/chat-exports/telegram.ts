import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

import { z } from 'zod';

import { resolveExportFiles } from './files';
import { ChatExportConversation, ChatExportLoadOptions, ChatExportMessage } from './types';

// Telegram Desktop → Export Telegram data (JSON) writes result.json: either the
// whole account ({ chats: { list: [...] } }) or a single chat at the top level.
const RESULT_FILE_NAME = 'result.json';
const UNKNOWN_SENDER_NAME = 'Deleted Account';
const SAVED_MESSAGES_TITLE = 'Saved Messages';

const textPartSchema = z.union([z.string(), z.object({ text: z.string() }).passthrough()]);

const telegramMessageSchema = z
  .object({
    type: z.string(),
    date: z.string().optional(),
    date_unixtime: z.string().optional(),
    from: z.string().nullish(),
    text: z.union([z.string(), z.array(textPartSchema)]).optional(),
  })
  .passthrough();

const telegramChatSchema = z
  .object({
    id: z.union([z.number(), z.string()]),
    name: z.string().nullish(),
    type: z.string().optional(),
    messages: z.array(telegramMessageSchema),
  })
  .passthrough();

const telegramAccountExportSchema = z
  .object({ chats: z.object({ list: z.array(telegramChatSchema) }).passthrough() })
  .passthrough();

type TelegramMessage = z.infer<typeof telegramMessageSchema>;
type TelegramChat = z.infer<typeof telegramChatSchema>;

export const loadTelegramConversations = async (
  options: ChatExportLoadOptions,
): Promise<readonly ChatExportConversation[]> => {
  const files = await resolveExportFiles(
    options.exportPath,
    (filePath) => basename(filePath) === RESULT_FILE_NAME,
    'expected the result.json written by Telegram Desktop "Export Telegram data" in JSON format',
  );
  const conversations = await Promise.all(
    files.map(async (filePath) => parseTelegramExport(await readFile(filePath, 'utf8'), filePath)),
  );

  return conversations.flat();
};

export const parseTelegramExport = (
  json: string,
  sourcePath: string,
): readonly ChatExportConversation[] => {
  const raw: unknown = JSON.parse(json);
  const chats =
    typeof raw === 'object' && raw !== null && 'chats' in raw
      ? telegramAccountExportSchema.parse(raw).chats.list
      : [telegramChatSchema.parse(raw)];

  return chats.flatMap((chat) => toConversation(chat, sourcePath));
};

const toConversation = (chat: TelegramChat, sourcePath: string): readonly ChatExportConversation[] => {
  const messages = chat.messages.flatMap(toMessage);

  if (messages.length === 0) {
    return [];
  }

  return [
    {
      chatKey: String(chat.id),
      title: chat.name ?? SAVED_MESSAGES_TITLE,
      sourcePath,
      participantNames: [...new Set(messages.map((message) => message.senderName))],
      messages,
    },
  ];
};

const flattenText = (text: TelegramMessage['text']): string =>
  text === undefined
    ? ''
    : typeof text === 'string'
      ? text
      : text.map((part) => (typeof part === 'string' ? part : part.text)).join('');

const readTimestampMs = (message: TelegramMessage): number => {
  const timestampMs =
    message.date_unixtime !== undefined
      ? Number(message.date_unixtime) * 1000
      : message.date !== undefined
        ? Date.parse(message.date)
        : Number.NaN;

  if (!Number.isFinite(timestampMs)) {
    throw new Error(`Telegram message has no readable date: ${JSON.stringify(message).slice(0, 200)}`);
  }

  return timestampMs;
};

const toMessage = (message: TelegramMessage): readonly ChatExportMessage[] => {
  const text = flattenText(message.text).trim();

  if (message.type !== 'message' || text.length === 0) {
    return [];
  }

  return [{ senderName: message.from ?? UNKNOWN_SENDER_NAME, timestampMs: readTimestampMs(message), text }];
};
