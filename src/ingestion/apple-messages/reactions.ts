import type { PrismaClient } from '@prisma/client';
import { groupByToMap } from '../engine/grouping';
import {
  persistChatReactions,
  refreshReactionFlags,
  type ChatReaction,
  type ReactionTarget,
} from '../chat-history/reactions';
import { MESSAGE } from './read';

interface Tapback {
  readonly id: string;
  readonly target: string;
  readonly part: string;
  readonly actor: string | null;
  readonly actorKey: string | null;
  readonly at: Date | null;
  readonly action: 'add' | 'remove';
  readonly name: string;
  readonly type: number;
  readonly chat: string;
}
const symbols: readonly string[] = ['❤️', '👍', '👎', '😂', '‼️', '❓'];
const emoji = (e: Tapback) =>
  /^[a-z]+$/u.test(e.name) ? (symbols[e.type % 1000] ?? e.name) : e.name;

export function foldTapbacks(events: readonly Tapback[]): ChatReaction[] {
  const active = new Map<string, ChatReaction>();
  events.forEach((e) => {
    // Apple identifies a reaction slot by handle and message part. Unidentified events have no shared slot.
    const key = JSON.stringify([e.part, e.actorKey ?? e.id]);
    if (e.action === 'remove') {
      if (active.get(key)?.emoji === emoji(e)) active.delete(key);
    } else {
      active.set(key, {
        actor: e.actor,
        actorKey: e.actorKey,
        emoji: emoji(e),
        part: e.part,
        eventId: e.id,
        at: e.at?.toISOString() ?? null,
      });
    }
  });
  return [...active.values()];
}

export async function syncAppleReactions(
  db: PrismaClient,
  sourceId: string,
  snapshot: string,
  observedIds: ReadonlySet<string>
) {
  const [ordering] = await db.$queryRaw<{ historical: boolean }[]>`
    SELECT EXISTS(SELECT 1 FROM chat_reaction_snapshots old JOIN chat_reaction_snapshots newer
    ON newer.source_id=old.source_id AND newer.id>old.id WHERE old.source_id=${sourceId}::uuid AND old.snapshot_key=${snapshot}) AS historical`;
  if (ordering.historical) {
    await refreshReactionFlags(db, sourceId);
    return 0;
  }
  // Include retained event records: a partial database is not an instruction to undo a tapback.
  const events = await db.$queryRaw<Tapback[]>`
    SELECT e.external_id AS id,r.external_id AS target,ref->>'nativeTarget' AS part,
      COALESCE(i.display_name,v.metadata->>'sender_handle') AS actor, coalesce(v.metadata->>'sender_handle',i.external_id) AS "actorKey",
      e.occurred_at AS at, v.metadata->'reaction'->>'action' AS action,
      v.metadata->'reaction'->>'name' AS name,(v.metadata->'reaction'->>'type')::int AS type,c.external_id AS chat
    FROM active_records e JOIN record_versions current ON current.id=e.current_version_id
    JOIN LATERAL (SELECT history.* FROM record_versions history
      WHERE history.record_id=e.id AND history.version<=current.version
        AND history.metadata->'reaction'->>'action' IN ('add','remove')
        AND history.metadata->'references' @> '[{"key":"reaction_to"}]'::jsonb
      ORDER BY history.version DESC LIMIT 1) v ON true
    CROSS JOIN LATERAL jsonb_array_elements(v.metadata->'references') ref
    JOIN active_records r ON r.external_id=ref->>'target' AND r.record_type_key=${MESSAGE}
    JOIN active_collections c ON c.id=r.collection_id
    LEFT JOIN active_person_identities i ON i.id=e.author_identity_id
    LEFT JOIN LATERAL (SELECT (raw.payload_json->>'row_id')::bigint AS n FROM record_version_raw_items l
      JOIN raw_items raw ON raw.id=l.raw_item_id AND raw.raw_type_key='apple_messages_row'
      WHERE l.record_version_id=v.id ORDER BY raw.created_at DESC LIMIT 1) position ON true
    WHERE e.source_id=${sourceId}::uuid AND r.source_id=e.source_id AND e.record_type_key=${MESSAGE}
      AND ref->>'key'='reaction_to' AND v.metadata->'reaction'->>'action' IN ('add','remove')
    ORDER BY e.occurred_at,position.n,e.external_id`;
  const targets = [...groupByToMap(events, (e) => e.target)].map(([id, group]): ReactionTarget => {
    const active = foldTapbacks(group);
    return {
      externalId: id,
      chat: group[0].chat,
      parts: [],
      coverage: 'events',
      locator: 'message/' + id,
      reactions: active.filter((r) => r.eventId && observedIds.has(r.eventId)),
      retainedEvents: active.filter((r) => r.eventId && !observedIds.has(r.eventId)),
    };
  });
  return persistChatReactions(db, {
    sourceId,
    recordType: MESSAGE,
    snapshot,
    targets,
    actorsByChat: new Map(),
    completeChats: new Set(),
  });
}
