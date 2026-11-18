-- 1) Normalize chunking invariants
-- Ensure profile_key is always present so uniqueness constraints behave as intended.
UPDATE "text_chunks"
SET "profile_key" = 'atomic'
WHERE "profile_key" IS NULL;

-- 2) Denormalize retrieval-critical fields into chunk_embeddings
ALTER TABLE "chunk_embeddings"
  ADD COLUMN "chunk_type_key" TEXT,
  ADD COLUMN "profile_key" TEXT;

UPDATE "chunk_embeddings" AS ce
SET
  "chunk_type_key" = tc."chunk_type_key",
  "profile_key" = tc."profile_key"
FROM "text_chunks" AS tc
WHERE tc."id" = ce."text_chunk_id"
  AND (ce."chunk_type_key" IS NULL OR ce."profile_key" IS NULL);

ALTER TABLE "chunk_embeddings"
  ALTER COLUMN "chunk_type_key" SET NOT NULL,
  ALTER COLUMN "profile_key" SET NOT NULL;

-- 3) Best-effort deduplication before adding uniqueness constraints
-- 3a) collections: re-point foreign keys then remove duplicates
WITH ranked_collections AS (
  SELECT
    id,
    source_id,
    collection_type_key,
    external_id,
    ROW_NUMBER() OVER (
      PARTITION BY source_id, collection_type_key, external_id
      ORDER BY created_at DESC, id DESC
    ) AS rn,
    FIRST_VALUE(id) OVER (
      PARTITION BY source_id, collection_type_key, external_id
      ORDER BY created_at DESC, id DESC
    ) AS canonical_id
  FROM "collections"
  WHERE external_id IS NOT NULL
),
collection_dupes AS (
  SELECT id, canonical_id
  FROM ranked_collections
  WHERE rn > 1
)
UPDATE "records" AS r
SET "collection_id" = d.canonical_id
FROM collection_dupes d
WHERE r.collection_id = d.id;

WITH ranked_collections AS (
  SELECT
    id,
    source_id,
    collection_type_key,
    external_id,
    ROW_NUMBER() OVER (
      PARTITION BY source_id, collection_type_key, external_id
      ORDER BY created_at DESC, id DESC
    ) AS rn
  FROM "collections"
  WHERE external_id IS NOT NULL
)
DELETE FROM "collections" AS c
USING ranked_collections rc
WHERE c.id = rc.id
  AND rc.rn > 1;

-- 3b) records: keep the newest record per (source_id, record_type_key, external_id)
WITH ranked_records AS (
  SELECT
    id,
    source_id,
    record_type_key,
    external_id,
    ROW_NUMBER() OVER (
      PARTITION BY source_id, record_type_key, external_id
      ORDER BY created_at DESC, id DESC
    ) AS rn
  FROM "records"
  WHERE external_id IS NOT NULL
)
DELETE FROM "records" AS r
USING ranked_records rr
WHERE r.id = rr.id
  AND rr.rn > 1;

-- 4) Enforce uniqueness where stable external IDs exist
ALTER TABLE "collections"
  ADD CONSTRAINT "collections_source_id_collection_type_key_external_id_key"
  UNIQUE ("source_id", "collection_type_key", "external_id");

ALTER TABLE "records"
  ADD CONSTRAINT "records_source_id_record_type_key_external_id_key"
  UNIQUE ("source_id", "record_type_key", "external_id");

-- 5) Enforce uniqueness on text chunks now that profile_key is non-null
ALTER TABLE "text_chunks"
  ALTER COLUMN "profile_key" SET NOT NULL;

DROP INDEX IF EXISTS "text_chunks_record_version_id_chunk_type_key_profile_key_chu_idx";
CREATE UNIQUE INDEX "text_chunks_record_version_id_chunk_type_key_profile_key_chunk_i_key"
  ON "text_chunks" ("record_version_id", "chunk_type_key", "profile_key", "chunk_index");

-- 6) Add supporting indexes for embedding-level filters
CREATE INDEX "chunk_embeddings_chunk_type_key_idx" ON "chunk_embeddings"("chunk_type_key");
CREATE INDEX "chunk_embeddings_profile_key_idx" ON "chunk_embeddings"("profile_key");
CREATE INDEX "chunk_embeddings_model_key_dimensions_chunk_type_key_profile_key_idx"
  ON "chunk_embeddings"("model_key", "dimensions", "chunk_type_key", "profile_key");

-- Replace the broad MiniLM index with a targeted one for Messenger message-window retrieval.
DROP INDEX IF EXISTS "chunk_embeddings_minilm_l6_v2_embedding_hnsw_idx";
CREATE INDEX "chunk_embeddings_minilm_message_window_embedding_hnsw_idx"
  ON "chunk_embeddings"
  USING hnsw ((embedding::halfvec(384)) halfvec_cosine_ops)
  WHERE "model_key" = 'sentence-transformers/all-MiniLM-L6-v2'
    AND dimensions = 384
    AND chunk_type_key = 'message_window';

-- 7) Time semantics: convert all instants to timestamptz, interpreting existing values as UTC.
ALTER TABLE "sources"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING "updated_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "deleted_at" TYPE TIMESTAMPTZ(3) USING "deleted_at" AT TIME ZONE 'UTC';

ALTER TABLE "import_batches"
  ALTER COLUMN "started_at" TYPE TIMESTAMPTZ(3) USING "started_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "completed_at" TYPE TIMESTAMPTZ(3) USING "completed_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "imported_at" TYPE TIMESTAMPTZ(3) USING "imported_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING "updated_at" AT TIME ZONE 'UTC';

ALTER TABLE "ingestion_runs"
  ALTER COLUMN "started_at" TYPE TIMESTAMPTZ(3) USING "started_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "completed_at" TYPE TIMESTAMPTZ(3) USING "completed_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING "updated_at" AT TIME ZONE 'UTC';

ALTER TABLE "raw_items"
  ALTER COLUMN "source_timestamp" TYPE TIMESTAMPTZ(3) USING "source_timestamp" AT TIME ZONE 'UTC',
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING "updated_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "deleted_at" TYPE TIMESTAMPTZ(3) USING "deleted_at" AT TIME ZONE 'UTC';

ALTER TABLE "people"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING "updated_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "deleted_at" TYPE TIMESTAMPTZ(3) USING "deleted_at" AT TIME ZONE 'UTC';

ALTER TABLE "person_identities"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING "updated_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "deleted_at" TYPE TIMESTAMPTZ(3) USING "deleted_at" AT TIME ZONE 'UTC';

ALTER TABLE "collections"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING "updated_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "deleted_at" TYPE TIMESTAMPTZ(3) USING "deleted_at" AT TIME ZONE 'UTC';

ALTER TABLE "collection_members"
  ALTER COLUMN "joined_at" TYPE TIMESTAMPTZ(3) USING "joined_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "left_at" TYPE TIMESTAMPTZ(3) USING "left_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING "updated_at" AT TIME ZONE 'UTC';

ALTER TABLE "records"
  ALTER COLUMN "occurred_at" TYPE TIMESTAMPTZ(3) USING "occurred_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING "updated_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "deleted_at" TYPE TIMESTAMPTZ(3) USING "deleted_at" AT TIME ZONE 'UTC';

ALTER TABLE "record_participants"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING "updated_at" AT TIME ZONE 'UTC';

ALTER TABLE "record_versions"
  ALTER COLUMN "start_at" TYPE TIMESTAMPTZ(3) USING "start_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "end_at" TYPE TIMESTAMPTZ(3) USING "end_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING "updated_at" AT TIME ZONE 'UTC';

ALTER TABLE "record_version_raw_items"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC';

ALTER TABLE "record_relations"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC';

ALTER TABLE "media_assets"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "updated_at" TYPE TIMESTAMPTZ(3) USING "updated_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "deleted_at" TYPE TIMESTAMPTZ(3) USING "deleted_at" AT TIME ZONE 'UTC';

ALTER TABLE "record_version_assets"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC';

ALTER TABLE "record_locations"
  ALTER COLUMN "captured_at" TYPE TIMESTAMPTZ(3) USING "captured_at" AT TIME ZONE 'UTC',
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC';

ALTER TABLE "text_chunks"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC';

ALTER TABLE "text_chunk_sources"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC';

ALTER TABLE "chunk_embeddings"
  ALTER COLUMN "created_at" TYPE TIMESTAMPTZ(3) USING "created_at" AT TIME ZONE 'UTC';
