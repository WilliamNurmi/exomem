import type { PrismaClient } from '@prisma/client';
import { splitIntoBatches } from '../shared/batching';
import { sha256Hex } from '../shared/hash';
import { buildMessengerMessageIdentityV2 } from '../facebook-messenger/transform';
import { groupByToMap } from '../engine/grouping';
import type { SyncStoredRecord } from '../engine';
import { fields, MESSAGE, type TelegramHistory } from './read';

export function legacyThreadId(chat: string) {
  const number = chat.match(/-?\d+$/u)?.[0];
  if (!number) throw new Error('A Telegram chat is missing its numeric ID.');
  return BigInt('0x' + sha256Hex('telegram:' + number).slice(0, 13)).toString();
}

async function adoptCollections(
  prisma: PrismaClient,
  sourceId: string,
  history: TelegramHistory,
  dryRun: boolean
) {
  const stored = await prisma.collection.findMany({
    where: { sourceId, collectionTypeKey: { in: ['messenger_thread', 'telegram_chat'] } },
    select: { id: true, collectionTypeKey: true, externalId: true },
  });
  const keys = [
    ...new Set([
      ...history.chats.map((c) => c.key),
      ...stored.flatMap((c) =>
        c.collectionTypeKey === 'telegram_chat' && c.externalId ? [c.externalId] : []
      ),
    ]),
  ];
  const byOldKey = groupByToMap(keys, legacyThreadId);
  const existing = new Set(
    stored.filter((c) => c.collectionTypeKey === 'telegram_chat').map((c) => c.externalId)
  );
  const pairs = stored.flatMap((c) => {
    const targets = c.externalId && byOldKey.get(c.externalId);
    return c.collectionTypeKey === 'messenger_thread' &&
      targets &&
      targets.length === 1 &&
      !existing.has(targets[0])
      ? [{ id: c.id, key: targets[0] }]
      : [];
  });
  if (!dryRun && pairs.length)
    await prisma.$executeRaw`UPDATE collections c SET collection_type_key='telegram_chat',external_id=x.key,
      metadata=coalesce(c.metadata,'{}') || jsonb_build_object('legacy_thread_id', c.external_id)
      FROM jsonb_to_recordset(${JSON.stringify(pairs)}::jsonb) AS x(id uuid,key text) WHERE c.id=x.id`;
  return Object.fromEntries(pairs.map((p) => [p.key, p.id]));
}

// The text adapter discarded native IDs. A unique old external ID in the original export can transfer its record UUID.
export async function adoptLegacyMessages(
  prisma: PrismaClient,
  sourceId: string,
  history: TelegramHistory,
  dryRun: boolean
) {
  const collections = await adoptCollections(prisma, sourceId, history, dryRun);
  const legacy = await prisma.record.findMany({
    where: { sourceId, recordTypeKey: 'messenger_message', deletedAt: null },
    select: {
      id: true,
      externalId: true,
      collectionId: true,
      authorPersonId: true,
      currentVersionId: true,
      currentVersion: { select: { metadata: true } },
    },
  });
  if (!legacy.length) return { metrics: { adopted: 0, unmatched: 0 }, records: [], collections };
  const matches = new Map<string, string | null>();
  history.chats.forEach((chat) => {
    const threadExternalId = legacyThreadId(chat.key);
    chat.events
      .filter((e) => e.raw.type === 'message' && e.body.trim())
      .forEach((event) => {
        if (!event.at) return;
        const { sourceMessageKey } = buildMessengerMessageIdentityV2({
          threadExternalId,
          timestampMs: event.at.getTime(),
          rawContentSha256: sha256Hex(event.body.trim()),
          occurrence: 0,
        });
        matches.set(sourceMessageKey, matches.has(sourceMessageKey) ? null : event.id);
      });
  });
  // An occurrence beyond zero proves that even a single candidate in a shorter export is ambiguous.
  legacy.forEach(({ externalId }) => {
    if (externalId && /:[1-9]\d*$/u.test(externalId))
      matches.delete(externalId.replace(/:\d+$/u, ':0'));
  });
  const nativeIds = await prisma.record.findMany({
    where: { sourceId, recordTypeKey: MESSAGE },
    select: { externalId: true },
  });
  const existing = new Set(nativeIds.map((r) => r.externalId));
  const rows = legacy.flatMap((row) => {
    const native = row.externalId && matches.get(row.externalId);
    return native && !existing.has(native) ? [{ row, native }] : [];
  });
  const adopted = dryRun
    ? rows.length
    : await splitIntoBatches(rows, 500).reduce(async (pending, batch) => {
        const count = await pending;
        const updated =
          await prisma.$executeRaw`UPDATE records r SET external_id=x.native,record_type_key=${MESSAGE}
        FROM jsonb_to_recordset(${JSON.stringify(batch.map(({ row, native }) => ({ id: row.id, native })))}::jsonb) AS x(id uuid,native text)
        WHERE r.id=x.id AND r.source_id=${sourceId}::uuid AND r.record_type_key='messenger_message'
        AND NOT EXISTS(SELECT 1 FROM records n WHERE n.source_id=r.source_id AND n.record_type_key=${MESSAGE} AND n.external_id=x.native)`;
        return count + updated;
      }, Promise.resolve(0));
  const records: SyncStoredRecord[] = rows.map(({ row, native }) => ({
    recordId: row.id,
    recordTypeKey: MESSAGE,
    externalId: native,
    collectionId: row.collectionId,
    authorPersonId: row.authorPersonId,
    currentVersionId: row.currentVersionId,
    isDeleted: false,
    contentSignature:
      typeof fields(row.currentVersion?.metadata).content_signature_v1 === 'string'
        ? String(fields(row.currentVersion?.metadata).content_signature_v1)
        : null,
  }));
  return { metrics: { adopted, unmatched: legacy.length - adopted }, records, collections };
}
