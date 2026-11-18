-- Lexical/hybrid search support (roadmap item 15).
-- FTS word/phrase tiers hit this GIN index instead of computing tsvectors
-- per row; exact-title lookups hit the lower(title) btree.
CREATE INDEX "text_chunks_text_simple_tsv_idx"
  ON "text_chunks"
  USING GIN (to_tsvector('simple', "text"));

CREATE INDEX "record_versions_title_lower_idx"
  ON "record_versions" (lower("title"));
