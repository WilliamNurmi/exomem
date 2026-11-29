import type { PrismaClient } from '@prisma/client';
import { persistChatReactions, type ReactionTarget } from '../chat-history/reactions';
import { extractMessengerThreadExternalIdFromThreadPath } from '../facebook-messenger/thread-identifiers';
import { isMessengerTombstoneDisplayName } from '../facebook-messenger/transcript-history';
import type { ThreadAggregation } from '../facebook-messenger/types';
import { decodeMetaText } from './text';

const name = (value: string) => decodeMetaText(value).trim().normalize();
const actorKey = (value: string) =>
  isMessengerTombstoneDisplayName(value) ? null : name(value).toLowerCase();

export function syncMetaReactions(
  db: PrismaClient,
  sourceId: string,
  snapshot: string,
  threads: readonly ThreadAggregation[],
  scope?: ReadonlySet<string> | 'source'
) {
  const reportsLists = threads.some((thread) =>
    thread.messages.some((message) => Array.isArray(message.payload.reactions))
  );
  const actorsByChat = new Map<string, Set<string>>();
  const targets = threads.flatMap((thread) => {
    const chat = extractMessengerThreadExternalIdFromThreadPath(thread.threadPath);
    const actors = new Set(thread.participants.flatMap((p) => actorKey(p.name) ?? []));
    actorsByChat.set(chat, actors);
    const counts = new Map<number, number>();
    thread.messages.forEach((m) =>
      counts.set(m.occurredAt.getTime(), (counts.get(m.occurredAt.getTime()) ?? 0) + 1)
    );
    return thread.messages.map((m): ReactionTarget => {
      const p = m.payload;
      const parts = [
        ...(m.normalizedContent ? ['text'] : []),
        ...(['photos', 'videos', 'gifs', 'audio_files', 'files'] as const).flatMap((k) =>
          p[k]?.length ? [k] : []
        ),
        ...(p.sticker?.uri ? ['sticker'] : []),
        ...(p.share?.link ? ['share'] : []),
        ...(p.call_duration !== undefined ? ['call'] : []),
      ];
      const reactions = (p.reactions ?? []).map((r) => {
        const key = actorKey(r.actor);
        if (key) actors.add(key);
        return {
          actor: key ? name(r.actor) : null,
          actorKey: key,
          emoji: decodeMetaText(r.reaction),
          at:
            r.timestamp !== undefined &&
            Number.isFinite(r.timestamp) &&
            Math.abs(r.timestamp) <= 8.64e12
              ? new Date(r.timestamp * 1000).toISOString()
              : null,
        };
      });
      const stamp = m.occurredAt.getTime();
      const original = m.originalPayload ?? m.observation?.payload;
      const nativeId = original?.message_id;
      const continuityKey = !nativeId && counts.get(stamp) === 1 ? chat + '/' + stamp : null;
      return {
        externalId: m.sourceMessageKey,
        continuityKey,
        chat,
        author: actorKey(m.senderRawName),
        locator: m.sourcePath,
        parts,
        reactions,
        coverage:
          p.is_unsent ||
          p.is_geoblocked_for_viewer ||
          p.is_unsent_image_by_messenger_kid_parent ||
          !actorKey(m.senderRawName)
            ? 'redacted'
            : p.reactions
              ? 'list'
              : reportsLists && original?.reactions !== null
                ? 'omitted'
                : 'unavailable',
      };
    });
  });
  return persistChatReactions(db, {
    sourceId,
    recordType: 'messenger_message',
    snapshot,
    targets,
    actorsByChat,
    completeChats: scope ?? new Set(actorsByChat.keys()),
  });
}
