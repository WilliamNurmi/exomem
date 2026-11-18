-- AlterTable
ALTER TABLE "text_chunks"
  ALTER COLUMN "start_ms" TYPE BIGINT USING "start_ms"::bigint,
  ALTER COLUMN "end_ms" TYPE BIGINT USING "end_ms"::bigint;

-- AlterTable
ALTER TABLE "text_chunk_sources"
  ALTER COLUMN "start_ms" TYPE BIGINT USING "start_ms"::bigint,
  ALTER COLUMN "end_ms" TYPE BIGINT USING "end_ms"::bigint;
