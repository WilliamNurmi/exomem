import { Prisma, PrismaClient } from '@prisma/client';

import { parseCliArgs, readNumberArg, readStringArg } from '../ingestion/core/cli';
import {
  buildMessengerMessageIdentityV2,
  MESSENGER_MESSAGE_IDENTITY_V2_PREFIX,
} from '../ingestion/facebook-messenger/transform';
import { extractMessengerThreadExternalIdFromThreadPath } from '../ingestion/facebook-messenger/thread-identifiers';
import { splitIntoBatches } from '../ingestion/shared/batching';

const DEFAULT_SOURCE_KEY = 'facebook_messenger';
const DEFAULT_BATCH_SIZE = 2000;

interface MessengerIdentityMigrationPlanRow {
  readonly recordId: string;
  readonly externalIdV1: string;
  readonly externalIdV2: string;
  readonly sourceOrderKeyV2: string;
}

export interface MessengerIdentityMigrationPlan {
  readonly totalMessageRecords: number;
  readonly alreadyV2Count: number;
  readonly plannedCount: number;
  readonly rows: readonly MessengerIdentityMigrationPlanRow[];
}

interface StoredMessageRow {
  readonly record_id: string;
  readonly external_id: string;
  readonly occurred_at: Date;
  readonly source_order_key: string | null;
  readonly thread_path: string | null;
  readonly raw_text_sha256: string | null;
}

/**
 * Recomputes dump-stable v2 external ids for legacy messenger_message records
 * from stored record/version metadata. Occurrence assignment within a
 * (thread, timestamp, content) group follows the v1 aggregation order
 * (fileIndex/indexInFile descending), which v1 source_order_keys sort
 * descending — matching what a fresh v2 ingest of the same dump produces.
 */
export const planMessengerIdentityMigration = async (
  prisma: PrismaClient,
  sourceId: string
): Promise<MessengerIdentityMigrationPlan> => {
  const rows = await prisma.$queryRaw<readonly StoredMessageRow[]>(Prisma.sql`
    SELECT
      r.id::text AS record_id,
      r.external_id,
      r.occurred_at,
      r.source_order_key,
      r.metadata->>'thread_path' AS thread_path,
      rv.metadata->>'raw_text_sha256' AS raw_text_sha256
    FROM records r
    LEFT JOIN record_versions rv ON rv.id = r.current_version_id
    WHERE r.source_id = ${sourceId}::uuid
      AND r.record_type_key = 'messenger_message'
  `);
  const legacyRows = rows.filter(
    (row) => !row.external_id.startsWith(MESSENGER_MESSAGE_IDENTITY_V2_PREFIX)
  );

  legacyRows.forEach((row) => {
    if (row.thread_path === null || row.raw_text_sha256 === null) {
      throw new Error(
        `Record ${row.record_id} is missing thread_path or raw_text_sha256; cannot derive v2 identity.`
      );
    }
  });

  const groups = new Map<string, StoredMessageRow[]>();

  legacyRows.forEach((row) => {
    const threadExternalId = extractMessengerThreadExternalIdFromThreadPath(
      row.thread_path ?? ''
    );
    const groupKey = `${threadExternalId}:${String(row.occurred_at.getTime())}:${(row.raw_text_sha256 ?? '').slice(0, 16)}`;
    const group = groups.get(groupKey);

    if (group === undefined) {
      groups.set(groupKey, [row]);
      return;
    }

    group.push(row);
  });

  const plannedRows: MessengerIdentityMigrationPlanRow[] = [];

  groups.forEach((groupRows) => {
    const orderedRows = groupRows
      .slice()
      .sort((left, right) =>
        (right.source_order_key ?? '').localeCompare(left.source_order_key ?? '')
      );

    orderedRows.forEach((row, occurrence) => {
      const identity = buildMessengerMessageIdentityV2({
        threadExternalId: extractMessengerThreadExternalIdFromThreadPath(
          row.thread_path ?? ''
        ),
        timestampMs: row.occurred_at.getTime(),
        rawContentSha256: row.raw_text_sha256 ?? '',
        occurrence,
      });

      plannedRows.push({
        recordId: row.record_id,
        externalIdV1: row.external_id,
        externalIdV2: identity.sourceMessageKey,
        sourceOrderKeyV2: identity.sourceOrderKey,
      });
    });
  });

  assertNoIdentityCollisions(rows, plannedRows);

  return {
    totalMessageRecords: rows.length,
    alreadyV2Count: rows.length - legacyRows.length,
    plannedCount: plannedRows.length,
    rows: plannedRows,
  };
};

const assertNoIdentityCollisions = (
  allRows: readonly StoredMessageRow[],
  plannedRows: readonly MessengerIdentityMigrationPlanRow[]
): void => {
  const migratedRecordIds = new Set(plannedRows.map((row) => row.recordId));
  const finalExternalIds = [
    ...allRows
      .filter((row) => !migratedRecordIds.has(row.record_id))
      .map((row) => row.external_id),
    ...plannedRows.map((row) => row.externalIdV2),
  ];
  const seen = new Set<string>();
  const collisions = finalExternalIds.filter((externalId) => {
    if (seen.has(externalId)) {
      return true;
    }

    seen.add(externalId);
    return false;
  });

  if (collisions.length > 0) {
    throw new Error(
      `Messenger identity migration would collide on ${String(collisions.length)} external ids ` +
        `(first: "${collisions[0]}"). Aborting.`
    );
  }
};

export const applyMessengerIdentityMigration = async (
  prisma: PrismaClient,
  plan: MessengerIdentityMigrationPlan,
  batchSize: number
): Promise<number> => {
  await splitIntoBatches(plan.rows, batchSize).reduce<Promise<void>>(
    async (promise, batch) => {
      await promise;

      if (batch.length === 0) {
        return;
      }

      const payload = JSON.stringify(
        batch.map((row) => ({
          record_id: row.recordId,
          external_id: row.externalIdV2,
          source_order_key: row.sourceOrderKeyV2,
        }))
      );

      await prisma.$executeRawUnsafe(
        `
          UPDATE records AS r
          SET
            external_id = row.external_id,
            source_order_key = row.source_order_key,
            updated_at = NOW()
          FROM jsonb_to_recordset($1::jsonb) AS row(
            record_id text,
            external_id text,
            source_order_key text
          )
          WHERE r.id = row.record_id::uuid
        `,
        payload
      );
    },
    Promise.resolve()
  );

  return plan.rows.length;
};

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    process.stdout.write(
      'Usage: pnpm migrate:messenger:identity-v2 [-- --source-key=<key>] [--batch-size=<n>] [--apply]\n' +
        'Dry-run by default: reports the migration plan without writing. Pass --apply to execute.\n'
    );
    return;
  }

  const sourceKey = readStringArg(args, 'source-key') ?? DEFAULT_SOURCE_KEY;
  const batchSize = readNumberArg(args, 'batch-size') ?? DEFAULT_BATCH_SIZE;
  const apply = args.has('apply');
  const prisma = new PrismaClient();

  try {
    const source = await prisma.source.findUnique({
      where: { key: sourceKey },
      select: { id: true },
    });

    if (source === null) {
      throw new Error(`Source "${sourceKey}" not found.`);
    }

    process.stdout.write(`Planning messenger identity v2 migration for "${sourceKey}"...\n`);
    const plan = await planMessengerIdentityMigration(prisma, source.id);

    process.stdout.write(
      `Message records: total=${String(plan.totalMessageRecords)} already_v2=${String(plan.alreadyV2Count)} to_migrate=${String(plan.plannedCount)}\n`
    );

    if (plan.rows.length > 0) {
      const sample = plan.rows[0];

      process.stdout.write(
        `Sample: ${sample.externalIdV1}\n     -> ${sample.externalIdV2} (order ${sample.sourceOrderKeyV2})\n`
      );
    }

    if (!apply) {
      process.stdout.write('Dry-run only. Re-run with --apply to migrate.\n');
      return;
    }

    const updatedCount = await applyMessengerIdentityMigration(prisma, plan, batchSize);

    process.stdout.write(`Migrated ${String(updatedCount)} messenger message records to identity v2.\n`);
  } finally {
    await prisma.$disconnect();
  }
};

if (require.main === module) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
