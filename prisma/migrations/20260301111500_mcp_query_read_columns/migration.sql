ALTER TABLE "records"
  ADD COLUMN "source_order_key" TEXT;

ALTER TABLE "text_chunks"
  ADD COLUMN "window_group_key" TEXT,
  ADD COLUMN "window_group_order" INTEGER;

UPDATE "records"
SET "source_order_key" = "metadata"->>'source_order_key'
WHERE "source_order_key" IS NULL
  AND "metadata" IS NOT NULL
  AND "metadata" ? 'source_order_key';

UPDATE "text_chunks"
SET
  "window_group_key" = "metadata"->>'window_group_key',
  "window_group_order" = CASE
    WHEN "metadata"->>'window_group_order' ~ '^-?[0-9]+$'
      THEN ("metadata"->>'window_group_order')::INTEGER
    ELSE NULL
  END
WHERE ("window_group_key" IS NULL OR "window_group_order" IS NULL)
  AND "metadata" IS NOT NULL
  AND (
    "metadata" ? 'window_group_key'
    OR "metadata" ? 'window_group_order'
  );

CREATE INDEX "records_collection_id_occurred_at_source_order_key_idx"
  ON "records"("collection_id", "occurred_at", "source_order_key");

CREATE INDEX "text_chunks_record_version_id_chunk_type_key_profile_key_window_group_order_chunk_index_idx"
  ON "text_chunks"(
    "record_version_id",
    "chunk_type_key",
    "profile_key",
    "window_group_order",
    "chunk_index"
  );
