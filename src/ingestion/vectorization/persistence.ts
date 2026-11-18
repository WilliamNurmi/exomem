import { Prisma, PrismaClient } from '@prisma/client';

import { splitIntoBatches } from '../shared/batching';

export interface ChunkEmbeddingInsertRow {
  readonly id: string;
  readonly textChunkId: string;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly chunkTypeKey: string;
  readonly profileKey: string;
  readonly values: readonly number[];
  readonly metadata: Record<string, unknown>;
}

export const persistChunkEmbeddings = async (
  prisma: PrismaClient | Prisma.TransactionClient,
  rows: readonly ChunkEmbeddingInsertRow[],
  batchSize: number,
): Promise<void> => {
  const batches = splitIntoBatches(rows, batchSize);

  await batches.reduce<Promise<void>>(async (promise, batch) => {
    await promise;

    await insertChunkEmbeddingBatch(prisma, batch);
  }, Promise.resolve());
};

const insertChunkEmbeddingBatch = async (
  prisma: PrismaClient | Prisma.TransactionClient,
  batch: readonly ChunkEmbeddingInsertRow[],
): Promise<void> => {
  if (batch.length === 0) {
    return;
  }

  const payload = JSON.stringify(batch.map(toBatchPayloadRow));

  await prisma.$executeRawUnsafe(
    `
      INSERT INTO chunk_embeddings (
        id,
        text_chunk_id,
        model_key,
        dimensions,
        chunk_type_key,
        profile_key,
        embedding,
        metadata,
        created_at
      )
      SELECT
        row.id::uuid,
        row.text_chunk_id::uuid,
        row.model_key,
        row.dimensions,
        row.chunk_type_key,
        row.profile_key,
        row.embedding_literal::halfvec,
        row.metadata,
        NOW()
      FROM jsonb_to_recordset($1::jsonb) AS row(
        id text,
        text_chunk_id text,
        model_key text,
        dimensions integer,
        chunk_type_key text,
        profile_key text,
        embedding_literal text,
        metadata jsonb
      )
      ON CONFLICT (text_chunk_id, model_key) DO NOTHING
    `,
    payload,
  );
};

const toBatchPayloadRow = (
  row: ChunkEmbeddingInsertRow,
): {
  readonly id: string;
  readonly text_chunk_id: string;
  readonly model_key: string;
  readonly dimensions: number;
  readonly chunk_type_key: string;
  readonly profile_key: string;
  readonly embedding_literal: string;
  readonly metadata: Record<string, unknown>;
} => ({
  id: row.id,
  text_chunk_id: row.textChunkId,
  model_key: row.modelKey,
  dimensions: row.dimensions,
  chunk_type_key: row.chunkTypeKey,
  profile_key: row.profileKey,
  embedding_literal: toHalfVecLiteral(row.values),
  metadata: row.metadata,
});

const toHalfVecLiteral = (values: readonly number[]): string =>
  `[${values.map((value) => value.toFixed(6)).join(',')}]`;
