CREATE INDEX "chunk_embeddings_harrier_1024_hnsw_idx"
  ON "chunk_embeddings"
  USING hnsw ((embedding::halfvec(1024)) halfvec_cosine_ops)
  WHERE "model_key" = 'microsoft/harrier-oss-v1-0.6b'
    AND "dimensions" = 1024;
