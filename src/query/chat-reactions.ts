import { buildExcludedCollectionIdsSqlCondition } from './visibility-exclusions';
import type { PrismaClient } from '@prisma/client';
import type { EffectiveReaction } from '../ingestion/chat-history/reactions';

export interface ReactionSummary {
  readonly snapshot: string;
  readonly coverage: string;
  readonly locator: string;
  readonly items: readonly EffectiveReaction[];
}

export async function getChatReactions(
  db: PrismaClient,
  recordId: string,
  snapshot?: string,
  excludeCollections: readonly string[] = []
): Promise<ReactionSummary | undefined> {
  const rows = await db.$queryRaw<ReactionSummary[]>`
    SELECT s.snapshot_key AS snapshot,o.coverage,o.locator,o.effective AS items FROM chat_reaction_observations o
    JOIN chat_reaction_snapshots s ON s.id=o.snapshot_id WHERE o.record_id=${recordId}::uuid
    AND (${snapshot ?? null}::text IS NULL OR s.snapshot_key=${snapshot ?? null}) ORDER BY o.snapshot_id DESC LIMIT 1`;
  if (!rows.length) return undefined;
  const [row] = rows;
  if (!row.items.some((r) => r.eventId)) return row;
  const visible = await db.$queryRaw<{ id: string }[]>`
    SELECT e.external_id AS id FROM active_records e JOIN active_records target ON e.source_id=target.source_id
    WHERE target.id=${recordId}::uuid AND e.record_type_key=target.record_type_key
    AND e.external_id=ANY(${row.items.flatMap((r) => r.eventId ?? [])}::text[])
    AND (e.collection_id IS NULL OR NOT (e.collection_id=ANY(${[...excludeCollections]}::uuid[])))`;
  const ids = new Set(visible.map((r) => r.id));
  return { ...row, items: row.items.filter((r) => !r.eventId || ids.has(r.eventId)) };
}

export const visibleReactionFilter = (match: string, excluded?: string, recordAlias = 'r') =>
  `EXISTS (SELECT 1 FROM current_chat_reactions cr CROSS JOIN LATERAL jsonb_array_elements(cr.effective) item
    WHERE cr.record_id=${recordAlias}.id AND jsonb_build_array(item) @> ${match}::jsonb AND
    (item->>'eventId' IS NULL OR EXISTS (SELECT 1 FROM active_records ev WHERE ev.source_id=${recordAlias}.source_id
      AND ev.record_type_key=${recordAlias}.record_type_key AND ev.external_id=item->>'eventId'
      ${excluded ? 'AND ' + buildExcludedCollectionIdsSqlCondition('ev', excluded) : ''})))`;
