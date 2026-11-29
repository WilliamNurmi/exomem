import type { Prisma, PrismaClient } from '@prisma/client';
import { splitIntoBatches } from '../shared/batching';
import type { SourceSyncConfig, SyncChunkRowDraft } from './types';

interface Copy {
  readonly chunk: string;
  readonly embedding: string;
}

export async function reusableEmbeddings(
  config: SourceSyncConfig,
  rows: readonly SyncChunkRowDraft[]
) {
  const vectorization = config.vectorization;
  if (!vectorization?.reusePrevious || config.chunking.chunkRefreshMode !== 'changed') return [];
  const service = vectorization.service;
  const matches: Copy[] = [];
  await splitIntoBatches(rows, config.batchSize).reduce(async (p, batch) => {
    await p;
    const candidates = batch.map((r) => ({
      id: r.id,
      version: r.recordVersionId,
      type: r.chunkTypeKey,
      profile: r.profileKey,
      idx: r.chunkIndex,
      text: r.text,
    }));
    const found = await config.prisma.$queryRaw<Copy[]>`
      SELECT x.id AS chunk,e.id::text AS embedding
      FROM jsonb_to_recordset(${JSON.stringify(candidates)}::jsonb) x(id text,version uuid,type text,profile text,idx int,text text)
      JOIN record_versions v ON v.id=x.version JOIN records r ON r.id=v.record_id
      JOIN text_chunks c ON c.record_version_id=r.current_version_id AND c.chunk_type_key=x.type
        AND c.profile_key=x.profile AND c.chunk_index=x.idx AND c.text=x.text
      JOIN chunk_embeddings e ON e.text_chunk_id=c.id
      WHERE r.current_version_id<>x.version AND e.model_key=${service.provider.modelKey}
        AND e.dimensions=${service.provider.dimensions} AND e.metadata->>'vectorization_version'=${vectorization.vectorizationVersion}
        AND e.metadata->>'provider_key'=${service.provider.providerKey} AND e.metadata->>'backend_type'=${service.provider.backendType}
        AND e.metadata->'normalize_vectors'=to_jsonb(${service.config.normalizeVectors}::boolean)`;
    matches.push(...found);
  }, Promise.resolve());
  return matches;
}

export async function copyEmbeddings(
  tx: Prisma.TransactionClient | PrismaClient,
  copies: readonly Copy[],
  batchSize: number
) {
  await splitIntoBatches(copies, batchSize).reduce(async (p, batch) => {
    await p;
    const count = await tx.$executeRaw`
      INSERT INTO chunk_embeddings(id,text_chunk_id,model_key,dimensions,chunk_type_key,profile_key,embedding,metadata)
      SELECT gen_random_uuid(),x.chunk,e.model_key,e.dimensions,e.chunk_type_key,e.profile_key,e.embedding,e.metadata
      FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) x(chunk uuid,embedding uuid)
      JOIN chunk_embeddings e ON e.id=x.embedding`;
    if (count !== batch.length)
      throw new Error('A source embedding changed during indexing. Retry this import.');
  }, Promise.resolve());
}
