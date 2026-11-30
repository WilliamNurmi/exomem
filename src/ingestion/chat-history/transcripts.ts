import { PrismaClient } from '@prisma/client';
import { createEstimatedTokenCounter, createMessengerChunkLayers } from '../chunking';
import {
  buildWindowedChunkRowsFromUnits,
  SyncChunkBuildContext,
  SyncRecordDraft,
  syncRecordIdentityKey,
} from '../engine';
import { groupByKey } from '../engine/grouping';
import { sha256Hex } from '../shared/hash';
import { eventChatKeys, type ChatHistory, type ChatSource } from './types';

interface Line {
  readonly id: string;
  readonly kind: string;
  readonly chat: string;
  readonly at: Date | null;
  readonly speaker: string;
  readonly text: string;
  readonly signature: string;
  readonly storedVersionId?: string;
}
const identity = (line: Line) =>
  syncRecordIdentityKey({ recordTypeKey: line.kind, externalId: line.id });
export const transcriptId = (chat: string, at: Date | null): string =>
  sha256Hex(JSON.stringify([chat, at?.toISOString().slice(0, 7)]));
const monthKey = (line: Line) => transcriptId(line.chat, line.at);
const render = (line: Line) =>
  [line.at?.toISOString(), line.speaker, line.text].filter(Boolean).join(' ');
// Stored chunk sources preserve the previous membership even after an interrupted import
// has moved the underlying record. This also repairs transcripts produced by older importers.
async function misplacedTranscriptMonths(
  prisma: PrismaClient,
  sourceId: string,
  transcript: string
) {
  const rows = await prisma.$queryRaw<{ month: string }[]>`
    SELECT t.external_id AS month FROM active_records t
    JOIN record_versions tv ON tv.id=t.current_version_id
    JOIN active_collections chat ON chat.id=t.collection_id
    WHERE t.source_id=${sourceId}::uuid AND t.record_type_key=${transcript} AND EXISTS (
      SELECT 1 FROM text_chunks c JOIN text_chunk_sources u ON u.text_chunk_id=c.id
      JOIN record_versions v ON v.id=u.source_record_version_id JOIN active_records r ON r.id=v.record_id
      JOIN record_versions current ON current.id=r.current_version_id
      WHERE c.record_version_id=tv.id AND ((r.collection_id IS DISTINCT FROM t.collection_id
        AND NOT coalesce((current.metadata->'chat_guids') ? chat.external_id, false))
        OR date_trunc('month',r.occurred_at AT TIME ZONE 'UTC')
          IS DISTINCT FROM date_trunc('month',tv.start_at AT TIME ZONE 'UTC')))`;
  return rows.map((row) => row.month);
}

export const buildChatTranscripts = async (
  source: ChatSource,
  prisma: PrismaClient,
  sourceId: string,
  history: Pick<ChatHistory, 'events' | 'chats' | 'labels'>,
  records: readonly SyncRecordDraft[],
  ownerName?: string
) => {
  const incoming = history.events.flatMap((e, i) =>
    eventChatKeys(e).map<Line>((chat) => ({
      id: e.id,
      kind: e.kind,
      chat,
      at: e.at,
      speaker:
        e.sender === source.owner
          ? (ownerName ?? 'Me')
          : String(
              records[i].version.metadata.sender_display_name ??
                history.labels.get(e.sender ?? '') ??
                e.sender ??
                ''
            ),
      text: e.text,
      signature: records[i].contentSignature,
    }))
  );
  const ids = new Set(incoming.map(identity));
  const stored = await prisma.record.findMany({
    where: { sourceId, recordTypeKey: { in: [...source.eventTypes] }, deletedAt: null },
    select: {
      externalId: true,
      recordTypeKey: true,
      occurredAt: true,
      collection: { select: { externalId: true } },
      authorIdentity: { select: { displayName: true } },
      currentVersion: { select: { id: true, bodyText: true, metadata: true } },
    },
  });
  const storedLines = stored.flatMap<Line>((row) => {
    const version = row.currentVersion;
    const id = row.externalId;
    if (!id || !row.collection?.externalId || !version) return [];
    const metadata = version.metadata;
    const meta =
      metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {};
    const keys = eventChatKeys({
      chat: row.collection.externalId,
      chats: Array.isArray(meta.chat_guids)
        ? [...new Set(meta.chat_guids.filter((key): key is string => typeof key === 'string'))]
        : undefined,
    });
    return keys.map((chat) => ({
      id,
      kind: row.recordTypeKey,
      chat,
      at: row.occurredAt,
      text: version.bodyText ?? '',
      speaker: String(meta.sender_display_name ?? row.authorIdentity?.displayName ?? ''),
      signature: String(meta.content_signature_v1 ?? ''),
      storedVersionId: version.id,
    }));
  });
  const affectedMonths = new Set([
    ...incoming.map(monthKey),
    ...storedLines.filter((line) => ids.has(identity(line))).map(monthKey),
    ...(await misplacedTranscriptMonths(prisma, sourceId, source.transcript)),
  ]);
  const retained = storedLines.filter(
    (line) => !ids.has(identity(line)) && affectedMonths.has(monthKey(line))
  );
  const groups = Object.entries(groupByKey([...incoming, ...retained], monthKey)).map(
    ([key, lines]) => {
      const ordered = [...(lines ?? [])].sort(
        (a, b) =>
          (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0) || (source.compareSameTimeEvents?.(a.id, b.id) ?? identity(a).localeCompare(identity(b)))
      );
      return { key, chat: ordered[0].chat, lines: ordered };
    }
  );
  const titles = new Map(history.chats.map((chat) => [chat.key, chat.title]));
  const retainedChatKeys = [...new Set(groups.map((group) => group.chat))].filter(
    (key) => !titles.has(key)
  );
  if (retainedChatKeys.length) {
    const collections = await prisma.collection.findMany({
      where: { sourceId, externalId: { in: retainedChatKeys } },
      select: { externalId: true, title: true },
    });
    collections.forEach(({ externalId, title }) => {
      if (externalId && title) titles.set(externalId, title);
    });
  }
  const chats = [
    ...new Set([...history.chats.map((c) => c.key), ...groups.map((g) => g.chat)]),
  ].map((key) => ({ key, title: titles.get(key) ?? key }));
  const drafts = groups.map<SyncRecordDraft>((group) => {
    const first = group.lines[0],
      last = group.lines[group.lines.length - 1];
    const title = titles.get(group.chat) ?? group.chat;
    return {
      recordTypeKey: source.transcript,
      externalId: group.key,
      collectionKey: group.chat,
      modality: 'TEXT',
      occurredAt: first.at,
      metadata: {},
      contentSignature: sha256Hex(
        JSON.stringify([
          source.normalizationVersion,
          title,
          group.lines.map((line) => [identity(line), line.signature, line.speaker]),
        ])
      ),
      version: {
        title,
        bodyText: group.lines.map(render).join('\n'),
        startAt: first.at,
        endAt: last.at,
        metadata: { normalization_version: source.normalizationVersion },
      },
      rawItemLinks: [],
    };
  });
  const chunks = async (ctx: SyncChunkBuildContext) => {
    const layers = createMessengerChunkLayers();
    const tokenCounter = createEstimatedTokenCounter();
    const outputs = await Promise.all(
      groups.map((group) => {
        const owner =
          ctx.activeVersionByIdentityKey[
            syncRecordIdentityKey({ recordTypeKey: source.transcript, externalId: group.key })
          ]?.versionId;
        const units = group.lines.map((line, i) => ({
          ownerRecordVersionId: owner,
          sourceRecordVersionId:
            line.storedVersionId ?? ctx.activeVersionByIdentityKey[identity(line)]?.versionId,
          windowGroupKey: group.key,
          windowGroupOrder: 0,
          unitKey: identity(line),
          unitOrder: i,
          text: render(line),
          startMs: line.at?.getTime(),
          endMs: line.at?.getTime(),
          metadata: {},
        }));
        return buildWindowedChunkRowsFromUnits({
          chunkingVersion: source.normalizationVersion,
          chunkLayers: layers,
          tokenCounter,
          unitsByLayerKey: { message_window: units },
        });
      })
    );
    return outputs.flat();
  };
  const populated = new Set(groups.map((g) => g.key));
  const empty = [...affectedMonths].filter((key) => !populated.has(key));
  const reconcileMembership = async () => {
    if (empty.length) {
      await prisma.record.updateMany({
        where: {
          sourceId,
          recordTypeKey: source.transcript,
          deletedAt: null,
          externalId: { in: empty },
        },
        data: { deletedAt: new Date() },
      });
    }
    // The rebuilt transcripts include senders whose messages a partial snapshot omitted.
    await prisma.$executeRaw`WITH months AS (
        SELECT id,current_version_id FROM active_records WHERE source_id=${sourceId}::uuid
          AND record_type_key=${source.transcript} AND external_id=ANY(${[...populated]}::text[])
      ), speakers AS (
        SELECT DISTINCT ON (t.id,r.author_person_id) t.id AS record_id,r.author_person_id AS person_id,
          r.author_identity_id AS identity_id
        FROM months t JOIN text_chunks c ON c.record_version_id=t.current_version_id
        JOIN text_chunk_sources u ON u.text_chunk_id=c.id JOIN record_versions v ON v.id=u.source_record_version_id
        JOIN active_records r ON r.id=v.record_id WHERE r.author_person_id IS NOT NULL
        ORDER BY t.id,r.author_person_id,r.author_identity_id
      ), retired AS (
        DELETE FROM record_participants p USING months t WHERE p.record_id=t.id AND p.role_key='participant'
          AND NOT EXISTS (SELECT 1 FROM speakers s WHERE s.record_id=p.record_id AND s.person_id=p.person_id)
      )
      INSERT INTO record_participants(id,record_id,person_id,person_identity_id,role_key,updated_at)
        SELECT gen_random_uuid(),record_id,person_id,identity_id,'participant',now() FROM speakers
        ON CONFLICT (record_id,person_id,role_key) DO NOTHING`;
  };
  return { drafts, chats, chunks, reconcileMembership };
};
