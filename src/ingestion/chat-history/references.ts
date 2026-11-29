import type { PrismaClient } from '@prisma/client';
import type { SyncRelationDraft } from '../engine';
import { groupByToMap } from '../engine/grouping';
import { splitIntoBatches } from '../shared/batching';

// A partial snapshot may contain just one endpoint. Keep explicit native references so either endpoint can arrive first.
export async function nativeReferences(
  db: PrismaClient,
  sourceId: string,
  kind: string,
  keys: readonly string[],
  incoming: readonly SyncRelationDraft[]
) {
  const stored = await db.$queryRaw<SyncRelationDraft[]>`
    SELECT ${kind}::text AS "fromRecordTypeKey", r.external_id AS "fromExternalId", ${kind}::text AS "toRecordTypeKey",
      x->>'target' AS "toExternalId",x->>'kind' AS "relationTypeKey",x->'metadata' AS metadata
    FROM active_records r CROSS JOIN LATERAL jsonb_array_elements(r.metadata->'native_references') x
    WHERE r.source_id=${sourceId}::uuid AND r.record_type_key=${kind}
    UNION ALL
    SELECT ${kind}::text,r.external_id,${kind}::text,t.external_id,e.relation_type_key,coalesce(e.metadata,'{}')
    FROM record_relations e JOIN active_records r ON r.id=e.from_record_id JOIN active_records t ON t.id=e.to_record_id
    WHERE r.source_id=${sourceId}::uuid AND r.record_type_key=${kind} AND e.relation_type_key=ANY(${[...keys]}::text[])`;
  const key = (e: SyncRelationDraft) => JSON.stringify([e.fromExternalId, e.relationTypeKey]);
  const refreshed = new Set(incoming.map(key));
  const retained = stored.filter(
    (e) => !refreshed.has(key(e)) || e.relationTypeKey === 'whatsapp_parent'
  );
  return [
    ...new Map(
      [...retained, ...incoming].map((e) => [JSON.stringify([key(e), e.toExternalId]), e])
    ).values(),
  ];
}

export async function rememberReferences(
  db: PrismaClient,
  sourceId: string,
  recordType: string,
  edges: readonly SyncRelationDraft[]
) {
  const rows = [...groupByToMap(edges, (e) => e.fromExternalId)].map(([id, refs]) => ({
    id,
    refs: refs
      .map((e) => ({ target: e.toExternalId, kind: e.relationTypeKey, metadata: e.metadata }))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.target.localeCompare(b.target)),
  }));
  await splitIntoBatches(rows, 500).reduce(async (p, batch) => {
    await p;
    await db.$executeRaw`UPDATE records r SET metadata=coalesce(r.metadata,'{}')||jsonb_build_object('native_references',p.refs)
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) AS p(id text,refs jsonb)
      WHERE r.source_id=${sourceId}::uuid AND r.record_type_key=${recordType} AND r.external_id=p.id AND r.metadata->'native_references' IS DISTINCT FROM p.refs`;
  }, Promise.resolve());
}
