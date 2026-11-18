ALTER TABLE "text_chunks"
  ADD COLUMN "is_boilerplate" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "text_chunks_chunk_type_key_profile_key_is_boilerplate_idx"
  ON "text_chunks"("chunk_type_key", "profile_key", "is_boilerplate");
