import { PrismaClient } from '@prisma/client';

import { parseCliArgs, readStringArg } from '../ingestion/core/cli';

const DEFAULT_SOURCE_KEY = 'facebook_messenger';

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    process.stdout.write(
      'Usage: pnpm ts:run src/scripts/backfill-messenger-window-groups.ts [--source-key=<key>]\n',
    );
    return;
  }

  const sourceKey = readStringArg(args, 'source-key') ?? DEFAULT_SOURCE_KEY;
  const prisma = new PrismaClient();

  try {
    const updatedChunkCount = await prisma.$executeRawUnsafe<number>(
      `
        WITH target_chunks AS (
          SELECT
            tc.id,
            CASE
              WHEN r.external_id IS NOT NULL AND r.external_id LIKE 'thread_transcript:%'
                THEN SUBSTRING(r.external_id FROM LENGTH('thread_transcript:') + 1)
              ELSE r.id::text
            END AS thread_external_id,
            TO_CHAR(
              TO_TIMESTAMP(
                (
                  COALESCE(
                    tc.start_ms,
                    (EXTRACT(EPOCH FROM r.occurred_at) * 1000)::bigint
                  )
                ) / 1000.0
              ) AT TIME ZONE 'UTC',
              'YYYY-MM'
            ) AS year_month
          FROM text_chunks tc
          JOIN record_versions rv
            ON rv.id = tc.record_version_id
          JOIN records r
            ON r.id = rv.record_id
          JOIN sources s
            ON s.id = r.source_id
          WHERE s.key = $1::text
            AND tc.chunk_type_key = 'message_window'
            AND (
              tc.window_group_key IS NULL
              OR tc.window_group_order IS NULL
            )
        )
        UPDATE text_chunks tc
        SET
          window_group_key = COALESCE(
            tc.window_group_key,
            CONCAT('thread:', target_chunks.thread_external_id, ':', target_chunks.year_month)
          ),
          window_group_order = COALESCE(
            tc.window_group_order,
            CAST(REPLACE(target_chunks.year_month, '-', '') AS int)
          )
        FROM target_chunks
        WHERE tc.id = target_chunks.id
      `,
      sourceKey,
    );
    const updatedSourceMetadataCount = await prisma.$executeRawUnsafe<number>(
      `
        UPDATE text_chunk_sources tcs
        SET metadata = COALESCE(tcs.metadata, '{}'::jsonb) || jsonb_build_object(
          'window_group_key',
          tc.window_group_key,
          'window_group_order',
          tc.window_group_order
        )
        FROM text_chunks tc
        JOIN record_versions rv
          ON rv.id = tc.record_version_id
        JOIN records r
          ON r.id = rv.record_id
        JOIN sources s
          ON s.id = r.source_id
        WHERE tc.id = tcs.text_chunk_id
          AND s.key = $1::text
          AND tc.chunk_type_key = 'message_window'
          AND tc.window_group_key IS NOT NULL
          AND tc.window_group_order IS NOT NULL
          AND (
            (tcs.metadata->>'window_group_key') IS NULL
            OR (tcs.metadata->>'window_group_order') IS NULL
          )
      `,
      sourceKey,
    );

    process.stdout.write(
      [
        `sourceKey=${sourceKey}`,
        `updated_chunks=${String(updatedChunkCount)}`,
        `updated_sources=${String(updatedSourceMetadataCount)}`,
      ].join(' ') + '\n',
    );
  } finally {
    await prisma.$disconnect();
  }
};

void main();
