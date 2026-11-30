import type { PrismaClient } from '@prisma/client';
import { dirname } from 'node:path';
import { groupByToMap } from '../engine/grouping';
import { sha256Hex } from '../shared/hash';
import { MESSAGE, readEvent, readTelegramSnapshot, type TelegramEvent } from './read';

export const RAW_MESSAGE = 'telegram_message_json';
export const RAW_EXPORT = 'telegram_export_json';
export const RAW_LOCATOR = 'telegram_message_location';
export const messageHash = (e: TelegramEvent) => sha256Hex(JSON.stringify(e.raw));
export async function messageEvidence(
  prisma: PrismaClient,
  sourceId: string,
  events: readonly TelegramEvent[]
) {
  // Reuse the final payload at each v1 path. New variants are immutable and keyed by their original JSON hash.
  const earlier = await prisma.$queryRaw<{ id: string; sha: string }[]>`
    SELECT DISTINCT ON (source_path) external_id AS id,sha256 AS sha FROM raw_items
    WHERE source_id=${sourceId}::uuid AND raw_type_key=${RAW_MESSAGE} AND deleted_at IS NULL AND source_path='message/'||external_id
    ORDER BY source_path,created_at DESC,raw_items.id DESC`;
  const hashes = new Map(earlier.map((r) => [r.id, r.sha]));
  const evidence = new Map(
    events.map((event) => {
      const hash = messageHash(event);
      return [
        event.id,
        { hash, path: 'message/' + event.id + (hashes.get(event.id) === hash ? '' : '/' + hash) },
      ];
    })
  );
  return (id: string) => {
    const item = evidence.get(id);
    if (!item) throw new Error('Missing Telegram JSON evidence for message ' + id);
    return item;
  };
}
export type MessageEvidence = Awaited<ReturnType<typeof messageEvidence>>;

export const locatorPath = (snapshot: string, id: string) =>
  'export/' + snapshot + '/message/' + id;

interface LaterMessage {
  readonly event: TelegramEvent;
  readonly older: TelegramEvent;
  readonly root: string;
}

interface StoredObservation {
  readonly id: string;
  readonly checksum: string;
  readonly path: string;
  readonly payload: unknown;
  readonly occurredAt: Date | null;
  readonly editedAt: string | null;
  readonly locator: string | null;
  readonly timezone: string | null;
}

export async function replayEvidence(
  prisma: PrismaClient,
  sourceId: string,
  checksum: string,
  events: readonly TelegramEvent[],
  timezone: string
) {
  const [order] = await prisma.$queryRaw<{ historical: boolean }[]>`
    SELECT EXISTS(SELECT 1 FROM chat_reaction_snapshots a JOIN chat_reaction_snapshots b
      ON b.source_id=a.source_id AND b.id>a.id WHERE a.source_id=${sourceId}::uuid AND a.snapshot_key=${checksum}) AS historical`;
  const later = new Map<string, LaterMessage>();
  if (!order.historical) return { historical: false, later };
  // Only a manifest actually linked to this message can supersede it. Missing rows in a partial export carry no evidence.
  const rows = await prisma.$queryRaw<StoredObservation[]>`
    WITH latest AS (
      SELECT DISTINCT ON (r.id) r.external_id AS id,m.sha256 AS checksum,m.file_path AS path,
        r.occurred_at AS "occurredAt",v.metadata->>'edited_at' AS "editedAt"
      FROM records r JOIN record_versions v ON v.id=r.current_version_id JOIN record_version_raw_items l ON l.record_version_id=r.current_version_id
      JOIN raw_items m ON m.id=l.raw_item_id AND m.raw_type_key=${RAW_EXPORT}
      JOIN chat_reaction_snapshots s ON s.source_id=m.source_id AND s.snapshot_key=m.sha256
      WHERE r.source_id=${sourceId}::uuid AND r.record_type_key=${MESSAGE} AND r.external_id=ANY(${events.map((e) => e.id)}::text[])
        AND s.id>(SELECT id FROM chat_reaction_snapshots WHERE source_id=r.source_id AND snapshot_key=${checksum})
      ORDER BY r.id,s.id DESC
    ) SELECT latest.*,i.metadata->>'json_pointer' AS locator,i.metadata->>'timezone' AS timezone,p.payload_json AS payload
      FROM latest LEFT JOIN raw_items i ON i.source_id=${sourceId}::uuid AND i.raw_type_key=${RAW_LOCATOR}
        AND i.external_id=latest.id AND i.source_path='export/'||latest.checksum||'/message/'||latest.id
      LEFT JOIN LATERAL (SELECT p.payload_json FROM raw_items p WHERE p.source_id=${sourceId}::uuid AND p.raw_type_key=${RAW_MESSAGE}
        AND p.external_id=latest.id AND p.source_path=i.metadata->>'payload_path' AND p.sha256=i.sha256 LIMIT 1) p ON true`;
  const original = new Map(events.map((e) => [e.id, e]));
  for (const [snapshotKey, group] of groupByToMap(rows, (r) => r.checksum)) {
    // v1 stored a locator only on the first occurrence of a raw payload. Its intact manifest is authoritative.
    const legacy = group.some((r) => !r.payload)
      ? await readTelegramSnapshot(group[0].path, timezone)
      : undefined;
    if (legacy && legacy.checksum !== snapshotKey)
      throw new Error(
        'A newer Telegram result.json has changed. Restore the original export before replaying the older one.'
      );
    const legacyEvents = new Map(legacy?.history.events.map((e) => [e.id, e]));
    group.forEach((row) => {
      const older = original.get(row.id);
      if (!older) throw new Error('Unexpected Telegram message outside replay scope.');
      const event =
        row.payload && row.locator
          ? readEvent(row.payload, older.chat, row.locator, row.timezone ?? timezone)
          : legacyEvents.get(row.id);
      if (!event || event.id !== older.id)
        throw new Error(
          'Missing newer Telegram message evidence. Re-import its original manifest before replaying.'
        );
      // v1 omitted the export timezone. Keep its accepted UTC timestamps for wall-clock-only dates.
      const accepted = row.payload
        ? event
        : {
            ...event,
            at: row.occurredAt,
            editedAt: row.editedAt ? new Date(row.editedAt) : undefined,
          };
      later.set(row.id, { event: accepted, older, root: dirname(row.path) });
    });
  }
  return { historical: true, later };
}
