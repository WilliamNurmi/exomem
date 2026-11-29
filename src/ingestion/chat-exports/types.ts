export const CHAT_EXPORT_FORMATS = ['whatsapp', 'telegram', 'apple_messages'] as const;

export type ChatExportFormat = (typeof CHAT_EXPORT_FORMATS)[number];

export type MessengerAdaptedChatFormat = Exclude<ChatExportFormat, 'apple_messages'>;

export const isChatExportFormat = (value: string): value is ChatExportFormat =>
  (CHAT_EXPORT_FORMATS as readonly string[]).includes(value);

export interface ChatExportMessage {
  readonly senderName: string;
  readonly timestampMs: number;
  readonly text: string;
}

// One conversation in a source-neutral shape. `chatKey` must stay the same
// across re-exports of the same chat, since thread identity derives from it.
export interface ChatExportConversation {
  readonly chatKey: string;
  readonly title: string;
  readonly sourcePath: string;
  readonly participantNames: readonly string[];
  readonly messages: readonly ChatExportMessage[];
}

export interface ChatExportLoadOptions {
  readonly exportPath: string;
  readonly localTimezone: string;
  readonly primaryUserName?: string;
}
