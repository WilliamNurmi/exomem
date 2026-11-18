import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve as resolvePath } from 'node:path';
import { performance } from 'node:perf_hooks';

import { parseCliArgs, readBooleanArg, readNumberArg, readStringArg } from '../ingestion/core/cli';
import { createVectorizationFromConfig, DEFAULT_EMBEDDING_POLICY } from '../ingestion/vectorization';
import type { EmbeddingBackendType } from '../ingestion/vectorization';
import { resolveEmbeddingDimensions } from '../ingestion/vectorization/model-dimensions';
import { ChunkEmbeddingInsertRow, persistChunkEmbeddings } from '../ingestion/vectorization/persistence';
import { defaultEmbeddingModelName, DEFAULT_SHARED_EMBEDDING_MODEL_NAME } from '../config/shared-parameters';

interface MissingChunkRow {
  readonly textChunkId: string;
  readonly chunkTypeKey: string;
  readonly profileKey: string;
  readonly text: string;
}

const DEFAULT_MODEL_KEY = DEFAULT_SHARED_EMBEDDING_MODEL_NAME;

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    printHelp();
    return;
  }

  if (args.has('embedding-normalize')) {
    throw new Error('Remove --embedding-normalize. Backfill always writes normalized vectors.');
  }

  const embeddingBackendType = parseBackendType(
    readStringArg(args, 'embedding-backend-type') ??
      process.env.EMBEDDING_BACKEND_TYPE ??
      'openai_compatible',
  );
  const embeddingModelKey =
    readStringArg(args, 'embedding-model-key') ??
    process.env.EMBEDDING_MODEL_NAME ??
    defaultEmbeddingModelName(embeddingBackendType);
  const embeddingDimensionsOverride =
    readNumberArg(args, 'embedding-dimensions') ??
    parseOptionalNumberEnv(process.env.EMBEDDING_DIMENSIONS);
  const embeddingDimensions = resolveEmbeddingDimensions({
    embeddingBackendType,
    embeddingModelName: embeddingModelKey,
    embeddingDimensionsOverride,
  });
  const embeddingEndpoint =
    readStringArg(args, 'embedding-endpoint') ??
    process.env.EXTERNAL_EMBEDDINGS_ENDPOINT ??
    process.env.EXOMEM_EMBEDDINGS_ENDPOINT ??
    'http://127.0.0.1:8000/v1/embeddings';
  const embeddingBatchSize = readNumberArg(args, 'embedding-batch-size') ?? 16;
  const embeddingConcurrency = readNumberArg(args, 'embedding-concurrency') ?? 1;
  const embeddingRetryAttempts = readNumberArg(args, 'embedding-retry-attempts') ?? 10;
  const embeddingRetryBaseDelayMs =
    readNumberArg(args, 'embedding-retry-base-delay-ms') ?? 2_000;

  const onlyCurrent = readBooleanArgWithDefault(args, 'only-current', true);
  const recordTypeKey = readStringArg(args, 'record-type-key') ?? 'messenger_thread_transcript';
  const chunkTypeKey = readStringArg(args, 'chunk-type-key') ?? 'message_window';
  const fetchBatchSize = readNumberArg(args, 'fetch-batch-size') ?? 128;
  const insertBatchSize = readNumberArg(args, 'insert-batch-size') ?? 32;
  const sleepMs = readNumberArg(args, 'sleep-ms') ?? 0;
  const resumeAfterTextChunkId = readStringArg(args, 'resume-after-text-chunk-id');
  const checkpointPath = resolvePath(
    readStringArg(args, 'checkpoint-path') ??
      `local/backfill-embeddings_${sanitizeFilename(
        `${embeddingModelKey}_${embeddingDimensions}_${recordTypeKey}_${chunkTypeKey}`,
      )}.json`,
  );

  if (!Number.isInteger(fetchBatchSize) || fetchBatchSize <= 0) {
    throw new Error('--fetch-batch-size must be a positive integer.');
  }

  if (!Number.isInteger(insertBatchSize) || insertBatchSize <= 0) {
    throw new Error('--insert-batch-size must be a positive integer.');
  }

  if (!Number.isInteger(sleepMs) || sleepMs < 0) {
    throw new Error('--sleep-ms must be zero or a positive integer.');
  }

  mkdirSync(dirname(checkpointPath), { recursive: true });

  const prisma = new PrismaClient();
  const vectorization = createVectorizationFromConfig({
    backendType: embeddingBackendType,
    modelKey: embeddingModelKey,
    dimensions: embeddingDimensions,
    endpoint: embeddingBackendType === 'openai_compatible' ? embeddingEndpoint : undefined,
    apiKey: process.env.OPENAI_API_KEY,
    organization: process.env.OPENAI_ORG_ID,
    normalizeVectors: DEFAULT_EMBEDDING_POLICY.normalizeVectors,
    batchSize: embeddingBatchSize,
    concurrency: embeddingConcurrency,
    retryMaxAttempts: embeddingRetryAttempts,
    retryBaseDelayMs: embeddingRetryBaseDelayMs,
  });

  try {
    await waitForEmbeddingService({
      embeddingBackendType,
      embeddingEndpoint,
      embeddingModelKey,
      maxWaitMs: 30 * 60_000,
    });

    const missingTotal = await countMissingEmbeddings({
      prisma,
      modelKey: vectorization.provider.modelKey,
      dimensions: vectorization.provider.dimensions,
      onlyCurrent,
      recordTypeKey,
      chunkTypeKey,
    });

    process.stdout.write(
      [
        `Backfill starting:`,
        `- modelKey=${vectorization.provider.modelKey}`,
        `- dimensions=${vectorization.provider.dimensions}`,
        `- endpoint=${embeddingBackendType === 'openai_compatible' ? embeddingEndpoint : '(local)'}`,
        `- onlyCurrent=${String(onlyCurrent)}`,
        `- recordTypeKey=${recordTypeKey}`,
        `- chunkTypeKey=${chunkTypeKey}`,
        `- missing=${missingTotal}`,
        `- checkpointPath=${checkpointPath}`,
        '',
      ].join('\n'),
    );

    // Mutating cursor is required for safe pagination without OFFSET.
    let mutatingResumeAfterTextChunkId = resumeAfterTextChunkId ?? null;
    let mutatingInsertedCount = 0;
    let mutatingFetchedCount = 0;
    let mutatingBatchIndex = 0;
    const startedAtMs = performance.now();
    let mutatingHasMore = true;

    while (mutatingHasMore) {
      const fetchStartedAtMs = performance.now();
      const missing = await fetchMissingChunks({
        prisma,
        modelKey: vectorization.provider.modelKey,
        dimensions: vectorization.provider.dimensions,
        onlyCurrent,
        recordTypeKey,
        chunkTypeKey,
        resumeAfterTextChunkId: mutatingResumeAfterTextChunkId,
        limit: fetchBatchSize,
      });
      const fetchDurationMs = performance.now() - fetchStartedAtMs;

      if (missing.length === 0) {
        mutatingHasMore = false;
        continue;
      }

      const embedStartedAtMs = performance.now();
      const vectorizationResult = await vectorization.service.vectorize({
        inputKind: 'document',
        texts: missing.map((row) => row.text),
      });
      const embedDurationMs = performance.now() - embedStartedAtMs;

      const embeddingRows: readonly ChunkEmbeddingInsertRow[] = missing.map((row, index) => ({
        id: randomUUID(),
        textChunkId: row.textChunkId,
        modelKey: vectorizationResult.modelKey,
        dimensions: vectorizationResult.dimensions,
        chunkTypeKey: row.chunkTypeKey,
        profileKey: row.profileKey,
        values: vectorizationResult.vectors[index],
        metadata: {
          provider_key: vectorizationResult.providerKey,
          backend_type: vectorizationResult.backendType,
          chunk_type_key: row.chunkTypeKey,
          profile_key: row.profileKey,
          backfill_version: 'chunk_embedding_backfill_v1',
        },
      }));

      const insertStartedAtMs = performance.now();
      await persistChunkEmbeddings(prisma, embeddingRows, insertBatchSize);
      const insertDurationMs = performance.now() - insertStartedAtMs;

      const nextCursor = missing[missing.length - 1].textChunkId;
      mutatingResumeAfterTextChunkId = nextCursor;
      mutatingInsertedCount += embeddingRows.length;
      mutatingFetchedCount += missing.length;
      mutatingBatchIndex += 1;

      writeCheckpoint(checkpointPath, {
        modelKey: vectorizationResult.modelKey,
        dimensions: vectorizationResult.dimensions,
        recordTypeKey,
        chunkTypeKey,
        onlyCurrent,
        resumeAfterTextChunkId: mutatingResumeAfterTextChunkId,
        fetched: mutatingFetchedCount,
        inserted: mutatingInsertedCount,
        updatedAtIso: new Date().toISOString(),
      });

      const elapsedMs = performance.now() - startedAtMs;
      const ratePerSec = elapsedMs <= 0 ? 0 : mutatingInsertedCount / (elapsedMs / 1000);

      process.stdout.write(
        [
          `batch=${mutatingBatchIndex}`,
          `inserted_total=${mutatingInsertedCount}`,
          `last_text_chunk_id=${mutatingResumeAfterTextChunkId}`,
          `fetch_ms=${fetchDurationMs.toFixed(0)}`,
          `embed_ms=${embedDurationMs.toFixed(0)}`,
          `insert_ms=${insertDurationMs.toFixed(0)}`,
          `rate_chunks_per_sec=${ratePerSec.toFixed(2)}`,
        ].join(' ') + '\n',
      );

      if (sleepMs > 0) {
        await sleep(sleepMs);
      }
    }

    const finishedMissing = await countMissingEmbeddings({
      prisma,
      modelKey: vectorization.provider.modelKey,
      dimensions: vectorization.provider.dimensions,
      onlyCurrent,
      recordTypeKey,
      chunkTypeKey,
    });
    const finishedElapsedMs = performance.now() - startedAtMs;

    process.stdout.write(
      [
        '',
        'Backfill completed:',
        `- inserted=${mutatingInsertedCount}`,
        `- remaining_missing=${finishedMissing}`,
        `- elapsed_ms=${finishedElapsedMs.toFixed(0)}`,
        '',
      ].join('\n'),
    );
  } finally {
    await prisma.$disconnect();
  }
};

const parseBackendType = (value: string): EmbeddingBackendType => {
  if (value === 'openai_compatible' || value === 'deterministic') {
    return value;
  }

  throw new Error(
    `Invalid --embedding-backend-type value "${value}". Expected openai_compatible|deterministic.`,
  );
};

const parseOptionalNumberEnv = (value: string | undefined): number | undefined => {
  if (value === undefined || value.trim().length === 0) {
    return undefined;
  }

  const parsed = Number(value);

  if (!Number.isFinite(parsed)) {
    throw new Error(`Expected EMBEDDING_DIMENSIONS to be a number, got "${value}".`);
  }

  return parsed;
};

const readBooleanArgWithDefault = (
  args: Map<string, string | boolean>,
  key: string,
  defaultValue: boolean,
): boolean => {
  const value = args.get(key);

  if (value === undefined) {
    return defaultValue;
  }

  return readBooleanArg(args, key);
};

const waitForEmbeddingService = async (options: {
  readonly embeddingBackendType: EmbeddingBackendType;
  readonly embeddingEndpoint: string;
  readonly embeddingModelKey: string;
  readonly maxWaitMs: number;
}): Promise<void> => {
  if (options.embeddingBackendType !== 'openai_compatible') {
    return;
  }

  const healthzUrl = resolveHealthzUrl(options.embeddingEndpoint);
  const deadlineMs = Date.now() + options.maxWaitMs;

  process.stdout.write(`Waiting for embedding service: ${healthzUrl}\n`);

  while (Date.now() < deadlineMs) {
    const response = await fetch(healthzUrl, { method: 'GET' }).catch(() => null);

    if (response?.ok !== true) {
      await sleep(5_000);
      continue;
    }

    const payload: unknown = await response.json().catch(() => null);

    if (payload === null) {
      await sleep(5_000);
      continue;
    }

    const model = readStringFromObject(payload, 'model');
    const device = readStringFromObject(payload, 'device');
    const status = readStringFromObject(payload, 'status');

    if (status === 'warming') {
      await sleep(5_000);
      continue;
    }

    process.stdout.write(
      `Embedding service ready: model=${model ?? '(unknown)'} device=${device ?? '(unknown)'}\n`,
    );

    if (model !== null && model !== options.embeddingModelKey) {
      throw new Error(
        `Embedding service at ${healthzUrl} is ready but loaded model "${model}", expected "${options.embeddingModelKey}".`,
      );
    }

    return;
  }

  throw new Error(
    `Embedding service at ${healthzUrl} did not become ready within ${options.maxWaitMs}ms.`,
  );
};

const resolveHealthzUrl = (embeddingEndpoint: string): string => {
  const parsed = new URL(embeddingEndpoint);
  parsed.pathname = '/healthz';
  parsed.search = '';
  parsed.hash = '';

  return parsed.toString();
};

const countMissingEmbeddings = async (options: {
  readonly prisma: PrismaClient;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly onlyCurrent: boolean;
  readonly recordTypeKey: string;
  readonly chunkTypeKey: string;
}): Promise<number> => {
  const rows = await options.prisma.$queryRawUnsafe<
    readonly { readonly count: bigint }[]
  >(
    `
      SELECT
        COUNT(*)::bigint AS count
      FROM text_chunks tc
      JOIN record_versions rv
        ON rv.id = tc.record_version_id
      JOIN records r
        ON r.id = rv.record_id
      LEFT JOIN chunk_embeddings ce
        ON ce.text_chunk_id = tc.id
       AND ce.model_key = $1::text
       AND ce.dimensions = $2::int
      WHERE ce.id IS NULL
        AND tc.chunk_type_key = $3::text
        AND r.record_type_key = $4::text
        AND (${options.onlyCurrent ? 'r.current_version_id = rv.id' : 'TRUE'})
    `,
    options.modelKey,
    options.dimensions,
    options.chunkTypeKey,
    options.recordTypeKey,
  );

  return rows.length === 0 ? 0 : Number(rows[0].count);
};

const fetchMissingChunks = async (options: {
  readonly prisma: PrismaClient;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly onlyCurrent: boolean;
  readonly recordTypeKey: string;
  readonly chunkTypeKey: string;
  readonly resumeAfterTextChunkId: string | null;
  readonly limit: number;
}): Promise<readonly MissingChunkRow[]> =>
  options.prisma.$queryRawUnsafe<readonly MissingChunkRow[]>(
    `
      SELECT
        tc.id::text AS "textChunkId",
        tc.chunk_type_key::text AS "chunkTypeKey",
        tc.profile_key::text AS "profileKey",
        tc.text::text AS "text"
      FROM text_chunks tc
      JOIN record_versions rv
        ON rv.id = tc.record_version_id
      JOIN records r
        ON r.id = rv.record_id
      LEFT JOIN chunk_embeddings ce
        ON ce.text_chunk_id = tc.id
       AND ce.model_key = $1::text
       AND ce.dimensions = $2::int
      WHERE ce.id IS NULL
        AND tc.chunk_type_key = $3::text
        AND r.record_type_key = $4::text
        AND (${options.onlyCurrent ? 'r.current_version_id = rv.id' : 'TRUE'})
        AND ($5::uuid IS NULL OR tc.id > $5::uuid)
      ORDER BY tc.id
      LIMIT $6::int
    `,
    options.modelKey,
    options.dimensions,
    options.chunkTypeKey,
    options.recordTypeKey,
    options.resumeAfterTextChunkId,
    options.limit,
  );

const writeCheckpoint = (
  filePath: string,
  payload: Record<string, unknown>,
): void => {
  writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
};

const sleep = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const sanitizeFilename = (value: string): string =>
  value.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 160);

const readStringFromObject = (value: unknown, key: string): string | null => {
  if (typeof value !== 'object' || value === null) {
    return null;
  }

  const raw = (value as Record<string, unknown>)[key];

  return typeof raw === 'string' ? raw : null;
};

const errorToString = (error: unknown): string =>
  error instanceof Error ? error.stack ?? error.message : String(error);

const printHelp = (): void => {
  process.stdout.write(`
Usage:
  pnpm exec ts-node src/scripts/backfill-chunk-embeddings.ts [options]

Options:
  --embedding-backend-type=<openai_compatible|deterministic>
  --embedding-model-key=<model>              (default: ${DEFAULT_MODEL_KEY})
  --embedding-dimensions=<n>                 (default: inferred for known models)
  --embedding-endpoint=<url>                 (default: http://127.0.0.1:8000/v1/embeddings)
  --embedding-batch-size=<n>                 (default: 16)
  --embedding-concurrency=<n>                (default: 1)
  --embedding-retry-attempts=<n>             (default: 10)
  --embedding-retry-base-delay-ms=<n>        (default: 2000)

  --only-current=true|false                  (default: true)
  --record-type-key=<value>                  (default: messenger_thread_transcript)
  --chunk-type-key=<value>                   (default: message_window)
  --fetch-batch-size=<n>                     (default: 128)
  --insert-batch-size=<n>                    (default: 32)
  --sleep-ms=<n>                             (default: 0)
  --resume-after-text-chunk-id=<uuid>
  --checkpoint-path=<path>                   (default: local/backfill-embeddings_*.json)

  --help                                     Show this help text
`);
};

void main().catch((error) => {
  process.stderr.write(`${errorToString(error)}\n`);
  process.exitCode = 1;
});
