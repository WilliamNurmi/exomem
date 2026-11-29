import type { PrismaClient } from '@prisma/client';
import { splitIntoBatches } from '../shared/batching';

interface NativeMessage {
  readonly id: string;
  readonly text: string;
  readonly sender?: string;
}

export async function retainNativeMessages<T extends NativeMessage>(
  db: PrismaClient,
  sourceId: string,
  kind: string,
  events: readonly T[],
  isRedacted: (event: T) => boolean
): Promise<readonly T[]> {
  const candidates = events.filter((e) => !e.sender || isRedacted(e));
  if (!candidates.length) return events;
  const previous = new Map<string, { text: string | null; sender: string | null }>();
  await splitIntoBatches(candidates, 1000).reduce(async (pending, batch) => {
    await pending;
    const rows = await db.$queryRaw<{ id: string; text: string | null; sender: string | null }[]>`
      SELECT r.external_id AS id,v.body_text AS text,
        coalesce(v.metadata->>'sender_handle',v.metadata->>'sender_jid',i.external_id) AS sender
      FROM active_records r JOIN record_versions v ON v.id=r.current_version_id
      LEFT JOIN active_person_identities i ON i.id=r.author_identity_id
      WHERE r.source_id=${sourceId}::uuid AND r.record_type_key=${kind}
      AND r.external_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(batch.map((e) => e.id))}::jsonb))`;
    rows.forEach((r) => previous.set(r.id, r));
  }, Promise.resolve());
  return events.map((e) => {
    const prior = previous.get(e.id);
    if (!prior) return e;
    return {
      ...e,
      sender: e.sender ?? prior.sender ?? undefined,
      text: isRedacted(e) && prior.text ? prior.text : e.text,
    };
  });
}
