-- AlterTable
ALTER TABLE "text_chunks"
  ADD COLUMN "chunk_type_key" TEXT,
  ADD COLUMN "profile_key" TEXT,
  ADD COLUMN "chunking_version" TEXT;

-- Backfill existing rows from legacy messenger-only chunk metadata.
UPDATE "text_chunks"
SET
  "chunk_type_key" = COALESCE("chunk_type_key", 'message_window'),
  "profile_key" = COALESCE("profile_key", "metadata" ->> 'profile_key'),
  "chunking_version" = COALESCE("chunking_version", 'messenger_chunking_v1')
WHERE "chunk_type_key" IS NULL
   OR "profile_key" IS NULL
   OR "chunking_version" IS NULL;

-- Enforce required chunk-layer provenance columns.
ALTER TABLE "text_chunks"
  ALTER COLUMN "chunk_type_key" SET NOT NULL,
  ALTER COLUMN "chunking_version" SET NOT NULL;

-- DropIndex
DROP INDEX "text_chunks_record_version_id_chunk_index_key";

-- CreateTable
CREATE TABLE "text_chunk_sources" (
    "id" UUID NOT NULL,
    "text_chunk_id" UUID NOT NULL,
    "source_record_version_id" UUID NOT NULL,
    "source_unit_key" TEXT NOT NULL,
    "source_unit_index" INTEGER NOT NULL,
    "char_start" INTEGER,
    "char_end" INTEGER,
    "start_ms" INTEGER,
    "end_ms" INTEGER,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "text_chunk_sources_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "text_chunks_chunk_type_key_idx" ON "text_chunks"("chunk_type_key");

-- CreateIndex
CREATE INDEX "text_chunks_profile_key_idx" ON "text_chunks"("profile_key");

-- CreateIndex
CREATE INDEX "text_chunks_record_version_id_chunk_type_key_profile_key_chu_idx" ON "text_chunks"("record_version_id", "chunk_type_key", "profile_key", "chunk_index");

-- CreateIndex
CREATE INDEX "text_chunk_sources_source_record_version_id_idx" ON "text_chunk_sources"("source_record_version_id");

-- CreateIndex
CREATE INDEX "text_chunk_sources_text_chunk_id_source_unit_index_idx" ON "text_chunk_sources"("text_chunk_id", "source_unit_index");

-- CreateIndex
CREATE UNIQUE INDEX "text_chunk_sources_text_chunk_id_source_record_version_id_sourc_key" ON "text_chunk_sources"("text_chunk_id", "source_record_version_id", "source_unit_key");

-- CreateIndex
CREATE INDEX "chunk_embeddings_deterministic_hash_v1_embedding_hnsw_idx" ON "chunk_embeddings" USING hnsw ((embedding::halfvec(384)) halfvec_cosine_ops) WHERE "model_key" = 'deterministic_hash_v1' AND dimensions = 384;

-- AddForeignKey
ALTER TABLE "text_chunk_sources" ADD CONSTRAINT "text_chunk_sources_text_chunk_id_fkey" FOREIGN KEY ("text_chunk_id") REFERENCES "text_chunks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "text_chunk_sources" ADD CONSTRAINT "text_chunk_sources_source_record_version_id_fkey" FOREIGN KEY ("source_record_version_id") REFERENCES "record_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
