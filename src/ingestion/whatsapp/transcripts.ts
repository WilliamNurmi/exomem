import type { PrismaClient } from '@prisma/client';
import type { SyncRecordDraft } from '../engine';
import { buildChatTranscripts } from '../chat-history/transcripts';
import type { History } from './read';
import { OWNER } from './sqlite';

export { transcriptId } from '../chat-history/transcripts';
export const EVENT_TYPES = ['whatsapp_message', 'whatsapp_call', 'whatsapp_status'] as const;
export const TRANSCRIPT = 'whatsapp_chat_transcript';
export const whatsappChatSource = {
  eventTypes: EVENT_TYPES,
  owner: OWNER,
  transcript: TRANSCRIPT,
  normalizationVersion: 'whatsapp_ios_v1',
};
export const transcriptDrafts = (
  prisma: PrismaClient,
  sourceId: string,
  history: History,
  records: readonly SyncRecordDraft[],
  ownerName?: string
) => buildChatTranscripts(whatsappChatSource, prisma, sourceId, history, records, ownerName);
