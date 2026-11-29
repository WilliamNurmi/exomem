import type { PrismaClient } from '@prisma/client';
import type { SourceSyncResult } from '../engine';
import { resolveChatPeople, writeChatParticipants, type Identities } from '../chat-history/people';
import type { History } from './read';
import { whatsappChatSource } from './transcripts';

export type { Identities } from '../chat-history/people';
const participants = (history: History) => ({
  ...history,
  members: history.members.map(({ chat, jid }) => ({ chat, handle: jid })),
});
export const resolvePeople = (
  prisma: PrismaClient,
  sourceId: string,
  history: History,
  ownerName: string | undefined,
  dryRun: boolean
) =>
  resolveChatPeople(
    whatsappChatSource,
    (jid) => !jid.endsWith('@g.us') && !jid.endsWith('@broadcast'),
    prisma,
    sourceId,
    participants(history),
    ownerName,
    dryRun
  );
export const writeParticipants = (
  prisma: PrismaClient,
  history: History,
  identities: Identities,
  result: SourceSyncResult,
  batchSize: number
) => {
  const people = participants(history);
  return writeChatParticipants(
    whatsappChatSource,
    prisma,
    {
      ...people,
      members: [
        ...people.members,
        ...history.chats.map((chat) => ({ chat: chat.key, handle: chat.key })),
      ],
    },
    identities,
    result,
    batchSize
  );
};
