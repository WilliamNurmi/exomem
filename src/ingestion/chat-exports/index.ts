import { sha256Hex } from '../shared/hash';
import { MessengerConversation, ParsedConversationFile } from '../facebook-messenger/types';

import { loadAppleMessagesConversations } from './apple-messages';
import { loadTelegramConversations } from './telegram';
import { ChatExportConversation, ChatExportFormat, ChatExportLoadOptions } from './types';
import { loadWhatsAppConversations } from './whatsapp';

export * from './types';

const LOADERS: Readonly<
  Record<ChatExportFormat, (options: ChatExportLoadOptions) => Promise<readonly ChatExportConversation[]>>
> = {
  whatsapp: loadWhatsAppConversations,
  telegram: loadTelegramConversations,
  apple_messages: loadAppleMessagesConversations,
};

// The Messenger pipeline keys threads by a numeric id at the end of the thread
// path and only ingests the inbox scope, so other chat exports borrow that shape.
const THREAD_SCOPE = 'inbox';
const THREAD_ID_HEX_DIGITS = 13;
const THREAD_SLUG_MAX_LENGTH = 40;

export const buildChatExportThreadPath = (format: ChatExportFormat, conversation: ChatExportConversation): string => {
  const numericId = BigInt(
    `0x${sha256Hex(`${format}:${conversation.chatKey}`).slice(0, THREAD_ID_HEX_DIGITS)}`,
  ).toString();
  const slug = conversation.title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .slice(0, THREAD_SLUG_MAX_LENGTH);

  return `${THREAD_SCOPE}/${slug.length > 0 ? slug : 'chat'}_${numericId}`;
};

// Messenger files list messages newest first; the pipeline restores source order from that.
export const toMessengerConversation = (
  format: ChatExportFormat,
  conversation: ChatExportConversation,
): MessengerConversation => ({
  title: conversation.title,
  thread_path: buildChatExportThreadPath(format, conversation),
  participants: conversation.participantNames.map((name) => ({ name })),
  messages: conversation.messages
    .map((message, index) => ({ message, index }))
    .sort((left, right) => left.message.timestampMs - right.message.timestampMs || left.index - right.index)
    .reverse()
    .map(({ message }) => ({
      sender_name: message.senderName,
      timestamp_ms: message.timestampMs,
      content: message.text,
    })),
  magic_words: [],
  is_still_participant: true,
});

export const loadChatExportConversationFiles = async (
  format: ChatExportFormat,
  options: ChatExportLoadOptions,
): Promise<readonly ParsedConversationFile[]> => {
  const conversations = await LOADERS[format](options);

  if (conversations.length === 0) {
    throw new Error(`The ${format} export at "${options.exportPath}" contains no conversations with text messages.`);
  }

  return conversations.map((conversation) => ({
    archivePath: conversation.sourcePath,
    fileIndex: 0,
    conversation: toMessengerConversation(format, conversation),
  }));
};
