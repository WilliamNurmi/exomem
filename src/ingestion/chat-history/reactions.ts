import type { Prisma, PrismaClient } from '@prisma/client';
import { groupByToMap } from '../engine/grouping';
import { splitIntoBatches } from '../shared/batching';

export interface ChatReaction {
  readonly emoji: string;
  readonly actor: string | null;
  readonly actorKey: string | null;
  readonly at: string | null;
  readonly part?: string;
  readonly eventId?: string;
  readonly unattributedCount?: number;
}

export interface EffectiveReaction extends ChatReaction {
  readonly status: 'observed' | 'retained';
  readonly snapshot: string;
  readonly actorSnapshot?: string;
  readonly timeSnapshot?: string;
}

export interface ReactionTarget {
  readonly externalId: string;
  readonly chat: string;
  readonly continuityKey?: string | null;
  readonly author?: string | null;
  readonly locator: string;
  readonly parts: readonly string[];
  readonly retainedEvents?: readonly ChatReaction[];
  readonly coverage:
    | 'list'
    | 'omitted'
    | 'unavailable'
    | 'redacted'
    | 'linked'
    | 'events'
    | 'counts';
  readonly unresolvedChoicePrefix?: string;
  readonly partialActorLists?: readonly string[];
  readonly reactions: readonly ChatReaction[];
}

interface Previous {
  readonly recordId: string;
  readonly omittedInSnapshot: boolean;
  readonly externalId: string;
  readonly chat: string;
  readonly continuityKey: string | null;
  readonly author: string | null;
  readonly parts: readonly string[];
  readonly effective: readonly EffectiveReaction[];
}

const sameChoice = (a: ChatReaction, b: ChatReaction) =>
  a.actorKey === b.actorKey && a.emoji === b.emoji && a.part === b.part;

export function resolveReactions(
  target: ReactionTarget,
  previous: Pick<Previous, 'effective' | 'parts'> | undefined,
  presentActors: ReadonlySet<string>,
  snapshot: string
): readonly EffectiveReaction[] {
  const observed = target.reactions.map((reaction) => ({
    ...reaction,
    status: 'observed' as const,
    snapshot,
  }));
  if (target.coverage === 'events') {
    return [
      ...observed,
      ...(target.retainedEvents ?? []).map((event) => ({
        ...event,
        status: 'retained' as const,
        snapshot:
          previous?.effective.find((old) => old.eventId === event.eventId)?.snapshot ?? snapshot,
      })),
    ];
  }
  if (!previous || target.coverage === 'linked') return observed;
  const unavailable =
    target.coverage === 'redacted' ||
    target.coverage === 'unavailable' ||
    !target.parts.length ||
    previous.parts.some((p) => !target.parts.includes(p));
  if (target.coverage === 'counts' && !unavailable) {
    // A group total reports which choices exist. A bounded recent-actor list can omit earlier participants.
    const partial = new Set(target.partialActorLists);
    const retained = previous.effective.filter(
      (old) =>
        ((old.actorKey && partial.has(old.emoji)) ||
          (target.unresolvedChoicePrefix &&
            old.emoji.startsWith(target.unresolvedChoicePrefix) &&
            !observed.some((current) => current.emoji === old.emoji))) &&
        !observed.some((current) => sameChoice(old, current))
    );
    return [...observed, ...retained.map((old) => ({ ...old, status: 'retained' as const }))];
  }
  // Match a multiset so identical emoji from several unnamed actors keep their multiplicity.
  const unmatched = [...previous.effective];
  const enriched = observed.map((entry): EffectiveReaction => {
    const sameTimeAndActor = unmatched.findIndex(
      (old) => sameChoice(entry, old) && old.at === entry.at
    );
    const exact =
      sameTimeAndActor >= 0
        ? sameTimeAndActor
        : unmatched.findIndex(
            (old) => sameChoice(entry, old) && (entry.actorKey !== null || !entry.at || !old.at)
          );
    const sameTime = (other: ChatReaction) =>
      entry.at !== null &&
      entry.at === other.at &&
      entry.emoji === other.emoji &&
      entry.part === other.part;
    const compatible = unmatched.filter(
      (old) => sameTime(old) && (!entry.actorKey || !old.actorKey)
    );
    const unique = compatible.length === 1 && observed.filter(sameTime).length === 1;
    const index = exact >= 0 ? exact : unique ? unmatched.indexOf(compatible[0]) : -1;
    if (index < 0) return entry;
    const [old] = unmatched.splice(index, 1);
    return {
      ...entry,
      ...(!entry.actorKey && old.actorKey
        ? {
            actorKey: old.actorKey,
            actor: old.actor,
            actorSnapshot: old.actorSnapshot ?? old.snapshot,
          }
        : {}),
      ...(!entry.at && old.at && entry.actorKey
        ? { at: old.at, timeSnapshot: old.timeSnapshot ?? old.snapshot }
        : {}),
    };
  });
  const retained = unmatched.flatMap((old) => {
    const actorObserved = old.actorKey && observed.some((r) => r.actorKey === old.actorKey);
    return unavailable || !old.actorKey || (!actorObserved && !presentActors.has(old.actorKey))
      ? [{ ...old, status: 'retained' as const }]
      : [];
  });
  return [...enriched, ...retained];
}

export interface ReactionInput {
  readonly sourceId: string;
  readonly recordType: string;
  readonly snapshot: string;
  readonly targets: readonly ReactionTarget[];
  readonly actorsByChat: ReadonlyMap<string, ReadonlySet<string>>;
  readonly completeChats: ReadonlySet<string> | 'source';
}

function matchRedactedTargets(rows: readonly Previous[], input: ReactionInput) {
  const byTime = new Map<string, Previous | null>();
  rows.forEach((row) => {
    if (row.continuityKey)
      byTime.set(row.continuityKey, byTime.has(row.continuityKey) ? null : row);
  });
  const direct = new Set(input.targets.map((t) => t.externalId));
  // A blank replacement can acquire a different content-derived ID. Prefer its earlier rich target only on a unique timestamp in both exports.
  const comparable = input.targets.map((t) => {
    const old = t.continuityKey && byTime.get(t.continuityKey);
    return old &&
      !t.parts.length &&
      old.parts.length &&
      !direct.has(old.externalId) &&
      (!t.author || t.author === old.author)
      ? { ...t, externalId: old.externalId, coverage: 'redacted' as const }
      : t;
  });
  const linked = input.targets.flatMap((t, index): ReactionTarget[] =>
    comparable[index].externalId === t.externalId
      ? []
      : [
          {
            ...t,
            continuityKey: null,
            coverage: 'linked',
            reactions: [],
            locator: comparable[index].externalId,
          },
        ]
  );
  return { comparable, linked };
}

function protectedActorsInChat(
  prior: ReadonlyMap<string, Previous>,
  targets: readonly ReactionTarget[]
) {
  const lostTargets = new Map<string, number>();
  const protectedActors = new Set<string>();
  targets.forEach((t) => {
    const old = prior.get(t.externalId);
    if (!old?.author) return;
    if (!t.author && t.coverage === 'redacted') protectedActors.add(old.author);
    if (old.parts.length && !t.parts.length)
      lostTargets.set(old.author, (lostTargets.get(old.author) ?? 0) + 1);
  });
  // A single disappeared attachment is evidence about its target. Repeated stripped messages also put the author's account in doubt.
  lostTargets.forEach((count, author) => {
    if (count > 1) protectedActors.add(author);
  });
  return protectedActors;
}

function availableActors(
  prior: ReadonlyMap<string, Previous>,
  comparable: readonly ReactionTarget[],
  input: ReactionInput
) {
  const targetsByChat = groupByToMap(comparable, (target) => target.chat);
  return new Map(
    [...input.actorsByChat].map(([chat, actors]) => {
      const protectedActors = protectedActorsInChat(prior, targetsByChat.get(chat) ?? []);
      return [chat, new Set([...actors].filter((actor) => !protectedActors.has(actor)))];
    })
  );
}

function planObservations(rows: readonly Previous[], input: ReactionInput) {
  const prior = new Map(rows.map((row) => [row.externalId, row]));
  const { comparable, linked } = matchRedactedTargets(rows, input);
  const available = availableActors(prior, comparable, input);
  const incoming = new Set([...linked, ...comparable].map((t) => t.externalId));
  const missing = rows
    .filter(
      (r) =>
        r.effective.length &&
        (input.completeChats === 'source' || input.completeChats.has(r.chat)) &&
        !incoming.has(r.externalId)
    )
    .map(
      (r): ReactionTarget => ({
        externalId: r.externalId,
        chat: r.chat,
        locator: 'absent from conversation',
        parts: [],
        coverage: 'unavailable',
        reactions: [],
      })
    );
  const targets = [
    ...comparable.filter(
      (t) => t.reactions.length || t.coverage === 'events' || prior.has(t.externalId)
    ),
    ...missing,
    ...linked,
  ];
  return targets.map((target) => {
    const old = prior.get(target.externalId);
    // A narrower replay may omit the other thread that established reaction-list coverage.
    const t =
      target.coverage === 'unavailable' && old?.omittedInSnapshot && incoming.has(target.externalId)
        ? { ...target, coverage: 'omitted' as const }
        : target;
    const effective = resolveReactions(t, old, available.get(t.chat) ?? new Set(), input.snapshot);
    // Keep the last intact target description while later exports redact its contents.
    const parts =
      (effective.length &&
        (t.coverage === 'redacted' ||
          t.coverage === 'unavailable' ||
          old?.parts.some((part) => !t.parts.includes(part)))) ||
      effective.some((r) => r.status === 'retained')
        ? [...new Set([...t.parts, ...(old?.parts ?? [])])]
        : t.parts;
    return {
      external_id: t.externalId,
      continuity: t.coverage === 'linked' ? null : (t.continuityKey ?? old?.continuityKey ?? null),
      author: t.author ?? old?.author ?? null,
      parts,
      coverage: t.coverage,
      locator: t.locator,
      observed: t.reactions,
      effective,
    };
  });
}

async function writeObservations(
  tx: Prisma.TransactionClient,
  input: ReactionInput,
  snapshotId: bigint,
  updates: ReturnType<typeof planObservations>
) {
  await splitIntoBatches(updates, 500).reduce(async (pending, batch) => {
    await pending;
    const [counts] = await tx.$queryRaw<{ matched: number }[]>`
    WITH incoming AS (
      SELECT r.id,p.* FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
        AS p(external_id text,continuity text,author text,parts jsonb,coverage text,locator text,observed jsonb,effective jsonb)
      JOIN records r ON r.external_id=p.external_id AND r.source_id=${input.sourceId}::uuid AND r.record_type_key=${input.recordType}
    ), stored AS (
      INSERT INTO chat_reaction_observations(record_id,snapshot_id,locator,coverage,continuity_key,target_author,target_parts,observed,effective)
      SELECT id,${snapshotId},locator,coverage,continuity,author,parts,observed,effective FROM incoming
      ON CONFLICT(record_id,snapshot_id) DO UPDATE SET
        (locator,coverage,continuity_key,target_author,target_parts,observed,effective)=
        (EXCLUDED.locator,EXCLUDED.coverage,EXCLUDED.continuity_key,EXCLUDED.target_author,EXCLUDED.target_parts,EXCLUDED.observed,EXCLUDED.effective)
      WHERE (chat_reaction_observations.locator,chat_reaction_observations.coverage,chat_reaction_observations.continuity_key,
        chat_reaction_observations.target_author,chat_reaction_observations.target_parts,chat_reaction_observations.observed,chat_reaction_observations.effective)
        IS DISTINCT FROM (EXCLUDED.locator,EXCLUDED.coverage,EXCLUDED.continuity_key,EXCLUDED.target_author,EXCLUDED.target_parts,EXCLUDED.observed,EXCLUDED.effective)
    ) SELECT count(*)::int AS matched FROM incoming`;
    if (counts.matched !== batch.length)
      throw new Error(
        'Reaction targets are missing. Import the corresponding messages before replaying observations.'
      );
  }, Promise.resolve());
}

// Replaying an old message version can rewrite its convenience flag even if that export had no reaction evidence.
export async function refreshReactionFlags(db: Prisma.TransactionClient, sourceId: string) {
  await db.$executeRaw`WITH current AS (
    SELECT DISTINCT ON (o.record_id) o.record_id, jsonb_array_length(o.effective)>0 AS present
    FROM chat_reaction_observations o JOIN chat_reaction_snapshots s ON s.id=o.snapshot_id
    WHERE s.source_id=${sourceId}::uuid ORDER BY o.record_id, o.snapshot_id DESC
  ) UPDATE records r SET metadata=coalesce(r.metadata,'{}') || jsonb_build_object('has_reactions',current.present)
    FROM current WHERE r.id=current.record_id AND r.metadata->'has_reactions' IS DISTINCT FROM to_jsonb(current.present)`;
}

export async function persistChatReactions(db: PrismaClient, input: ReactionInput) {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.sourceId}::text, 1))`;
      const [snapshot] = await tx.$queryRaw<{ id: bigint }[]>`
      INSERT INTO chat_reaction_snapshots (source_id,snapshot_key) VALUES (${input.sourceId}::uuid,${input.snapshot})
      ON CONFLICT (source_id,snapshot_key) DO UPDATE SET snapshot_key=EXCLUDED.snapshot_key RETURNING id`;
      const rows = await tx.$queryRaw<Previous[]>`
      SELECT DISTINCT ON (o.record_id) o.record_id::text AS "recordId",r.external_id AS "externalId",
        EXISTS (SELECT 1 FROM chat_reaction_observations replay WHERE replay.record_id=o.record_id
          AND replay.snapshot_id=${snapshot.id} AND replay.coverage='omitted') AS "omittedInSnapshot",
        c.external_id AS chat,o.continuity_key AS "continuityKey",o.target_author AS author,o.target_parts AS parts,o.effective
      FROM chat_reaction_observations o JOIN active_records r ON r.id=o.record_id
      JOIN active_collections c ON c.id=r.collection_id
      WHERE r.source_id=${input.sourceId}::uuid AND r.record_type_key=${input.recordType} AND o.snapshot_id<${snapshot.id}
      ORDER BY o.record_id,o.snapshot_id DESC`;
      const updates = planObservations(rows, input);
      await writeObservations(tx, input, snapshot.id, updates);
      await refreshReactionFlags(tx, input.sourceId);
      return updates.length;
    },
    { timeout: 600_000, maxWait: 30_000 }
  );
}
