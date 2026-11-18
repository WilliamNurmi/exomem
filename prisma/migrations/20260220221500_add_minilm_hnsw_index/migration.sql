-- Add ANN index for the default real embedding model used in dev runs.
-- This keeps retrieval evaluation and interactive query loops fast without indexing every model.
CREATE INDEX "chunk_embeddings_minilm_l6_v2_embedding_hnsw_idx"
  ON "chunk_embeddings"
  USING hnsw ((embedding::halfvec(384)) halfvec_cosine_ops)
  WHERE "model_key" = 'sentence-transformers/all-MiniLM-L6-v2'
    AND dimensions = 384;

