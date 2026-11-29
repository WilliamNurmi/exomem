import type { PrismaClient } from '@prisma/client';
import { persistChatReactions, type ReactionTarget } from '../chat-history/reactions';
import { isUnavailableAccountLabel } from '../chat-history/people';
import { groupByToMap } from '../engine/grouping';
import type { Identities } from './people';
import type { History } from './read';
import { OWNER } from './sqlite';

export function syncWhatsAppReactions(
  prisma: PrismaClient,
  sourceId: string,
  snapshot: string,
  history: History,
  identities: Identities
) {
  const members = groupByToMap(history.members, (member) => member.chat);
  const inactive = new Map(
    [...members].map(([chat, rows]) => [
      chat,
      new Set(rows.filter((row) => row.active === 0).map((row) => row.jid)),
    ])
  );
  const available = (chat: string, actor: string) =>
    !inactive.get(chat)?.has(actor) && !isUnavailableAccountLabel(history.labels.get(actor) ?? '');
  const actors = new Map(
    history.chats.map(({ key }) => [
      key,
      new Set([
        OWNER,
        ...(history.labels.has(key) && available(key, key) ? [key] : []),
        ...(members.get(key) ?? [])
          .filter((m) => m.active === 1 && available(key, m.jid))
          .map((m) => m.jid),
      ]),
    ])
  );
  const targets = history.events
    .filter((e) => e.kind === 'whatsapp_message')
    .map(
      (e): ReactionTarget => ({
        chat: e.chat,
        externalId: e.id,
        locator: e.database + '#' + e.rowKey,
        author: e.sender,
        parts: e.targetParts ?? [],
        coverage:
          e.metadata.message_type === 14 || !e.sender
            ? 'redacted'
            : e.receipt?.complete
              ? 'list'
              : 'unavailable',
        reactions: (e.receipt?.reactions ?? []).map((r) => {
          if (r.actorKey && available(e.chat, r.actorKey)) actors.get(e.chat)?.add(r.actorKey);
          return {
            ...r,
            actor: r.actorKey ? (identities.get(r.actorKey)?.displayName ?? r.actor) : null,
          };
        }),
      })
    );
  return persistChatReactions(prisma, {
    sourceId,
    recordType: 'whatsapp_message',
    snapshot,
    targets,
    actorsByChat: actors,
    completeChats: 'source',
  });
}
