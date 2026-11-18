CREATE INDEX IF NOT EXISTS "record_relations_from_record_id_relation_type_key_idx"
  ON "record_relations"("from_record_id", "relation_type_key");

CREATE INDEX IF NOT EXISTS "record_relations_to_record_id_relation_type_key_idx"
  ON "record_relations"("to_record_id", "relation_type_key");

CREATE INDEX IF NOT EXISTS "chunk_embeddings_minilm_block_rendered_embedding_hnsw_idx"
  ON "chunk_embeddings"
  USING hnsw ((embedding::halfvec(384)) halfvec_cosine_ops)
  WHERE "model_key" = 'sentence-transformers/all-MiniLM-L6-v2'
    AND dimensions = 384
    AND chunk_type_key = 'block_rendered';

CREATE INDEX IF NOT EXISTS "chunk_embeddings_minilm_page_rendered_section_embedding_hnsw_idx"
  ON "chunk_embeddings"
  USING hnsw ((embedding::halfvec(384)) halfvec_cosine_ops)
  WHERE "model_key" = 'sentence-transformers/all-MiniLM-L6-v2'
    AND dimensions = 384
    AND chunk_type_key = 'page_rendered_section';
