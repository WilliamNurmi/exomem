import { PrismaClient } from '@prisma/client';
import { performance } from 'node:perf_hooks';

import {
  parseCliArgs,
  readBooleanArg,
  readNumberArg,
  readStringArg,
} from '../ingestion/core/cli';
import {
  createVectorizationFromConfig,
  DEFAULT_MESSENGER_QUERY_INSTRUCTION,
  normalizeQueryInstruction,
  resolveDefaultQueryInstructionForModel,
} from '../ingestion/vectorization';
import type { EmbeddingBackendType } from '../ingestion/vectorization';
import { resolveEmbeddingDimensions } from '../ingestion/vectorization/model-dimensions';
import {
  createPgVectorCandidateRetriever,
  parseVectorSearchMode,
  SearchCandidate,
  SearchFilters,
  resolveVectorSearchSettings,
} from '../retrieval';
import { defaultEmbeddingModelName, DEFAULT_SHARED_EMBEDDING_MODEL_NAME } from '../config/shared-parameters';

const DEFAULT_TOP_K = 3;
const DEFAULT_PROFILE_KEY = 'window_200_100';
const DEFAULT_MODEL_KEY = DEFAULT_SHARED_EMBEDDING_MODEL_NAME;
const DEFAULT_CANDIDATE_MULTIPLIER = 200;
const MIN_CANDIDATE_LIMIT = 200;
const MAX_CANDIDATE_LIMIT = 20000;

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    printHelp();
    return;
  }

  const query = readStringArg(args, 'query');
  const topK = readNumberArg(args, 'top-k') ?? DEFAULT_TOP_K;
  const profileKey = readStringArg(args, 'profile-key') ?? DEFAULT_PROFILE_KEY;
  const profileKeys = parseStringListArg(readStringArg(args, 'profile-keys'));
  const includeProfileFilter = readBooleanArgWithDefault(
    args,
    'filter-by-profile',
    true,
  );
  const sourceKeys = parseStringListArg(readStringArg(args, 'source-keys'));
  const sourceIds = parseStringListArg(readStringArg(args, 'source-ids'));
  const recordTypeKeys = parseStringListArg(readStringArg(args, 'record-type-keys'));
  const chunkTypeKeys = parseStringListArg(readStringArg(args, 'chunk-type-keys'));
  const collectionExternalPathPrefixes = parseStringListArg(
    readStringArg(args, 'collection-path-prefixes'),
  );
  const outputJson = readBooleanArgWithDefault(args, 'json', false);
  const debug = readBooleanArgWithDefault(args, 'debug', false);
  const vectorSearchMode = parseVectorSearchMode(
    readStringArg(args, 'vector-search-mode') ?? 'hnsw',
  );
  const hnswEfSearchOverride = readNumberArg(args, 'hnsw-ef-search');

  if (query === undefined || query.trim().length === 0) {
    throw new Error('Missing required --query=<text>.');
  }

  if (!Number.isInteger(topK) || topK <= 0) {
    throw new Error('--top-k must be a positive integer.');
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
  const queryInstruction =
    normalizeQueryInstruction(readStringArg(args, 'query-instruction')) ??
    (resolveDefaultQueryInstructionForModel(embeddingModelKey) === undefined
      ? undefined
      : DEFAULT_MESSENGER_QUERY_INSTRUCTION);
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
  const embeddingBatchSize = readNumberArg(args, 'embedding-batch-size') ?? 32;
  const embeddingConcurrency = readNumberArg(args, 'embedding-concurrency') ?? 4;
  const embeddingRetryAttempts = readNumberArg(args, 'embedding-retry-attempts') ?? 3;
  const embeddingRetryBaseDelayMs =
    readNumberArg(args, 'embedding-retry-base-delay-ms') ?? 250;
  const embeddingNormalize = readBooleanArgWithDefault(
    args,
    'embedding-normalize',
    true,
  );
  const embeddingDocumentPrefix = readStringArg(args, 'embedding-document-prefix');
  const embeddingQueryPrefix = readStringArg(args, 'embedding-query-prefix');

  const prisma = new PrismaClient();
  const vectorization = createVectorizationFromConfig({
    backendType: embeddingBackendType,
    modelKey: embeddingModelKey,
    dimensions: embeddingDimensions,
    endpoint: embeddingBackendType === 'openai_compatible' ? embeddingEndpoint : undefined,
    apiKey: process.env.OPENAI_API_KEY,
    organization: process.env.OPENAI_ORG_ID,
    documentPrefix: embeddingDocumentPrefix,
    queryPrefix: embeddingQueryPrefix,
    normalizeVectors: embeddingNormalize,
    batchSize: embeddingBatchSize,
    concurrency: embeddingConcurrency,
    retryMaxAttempts: embeddingRetryAttempts,
    retryBaseDelayMs: embeddingRetryBaseDelayMs,
  });

  try {
    const hasEmbeddings = await checkHasEmbeddings(
      prisma,
      vectorization.provider.modelKey,
      vectorization.provider.dimensions,
    );

    if (!hasEmbeddings) {
      throw new Error(
        `No embeddings found for model "${vectorization.provider.modelKey}" (dimensions=${vectorization.provider.dimensions}). Re-ingest with matching embedding config first.`,
      );
    }

    const embeddingStartedAtMs = performance.now();
    const embeddingResult = await vectorization.service.vectorize({
      inputKind: 'query',
      texts: [query],
      queryInstruction,
    });
    const embeddingDurationMs = performance.now() - embeddingStartedAtMs;

    const candidateLimit = resolveCandidateLimit(topK);
    const vectorSearchSettings = resolveVectorSearchSettings({
      mode: vectorSearchMode,
      requestedLimit: candidateLimit,
      hnswEfSearchOverride,
    });
    const candidateRetriever = createPgVectorCandidateRetriever(prisma, {
      vectorSearch: {
        mode: vectorSearchMode,
        hnswEfSearchOverride,
      },
    });
    const filters = buildSearchFilters({
      sourceKeys,
      sourceIds,
      recordTypeKeys,
      chunkTypeKeys,
      collectionExternalPathPrefixes,
      profileKeys,
      includeProfileFilter,
      fallbackProfileKey: profileKey,
    });

    const searchStartedAtMs = performance.now();
    const candidates = await candidateRetriever.fetchCandidates({
      queryVector: embeddingResult.vectors[0],
      modelKey: embeddingResult.modelKey,
      dimensions: embeddingResult.dimensions,
      candidateLimit: vectorSearchSettings.effectiveLimit,
      filters,
    });
    const rows = candidates.slice(0, topK);
    const searchDurationMs = performance.now() - searchStartedAtMs;

    if (outputJson) {
      process.stdout.write(
        `${JSON.stringify(
          {
            query,
            modelKey: embeddingResult.modelKey,
            dimensions: embeddingResult.dimensions,
            returnedCount: rows.length,
            filters,
            results: rows.map(toJsonSerializableCandidate),
          },
          null,
          2,
        )}\n`,
      );
    } else {
      process.stdout.write(
        [
          rows.length === 0
            ? 'No results.'
            : formatSearchResults(rows),
        ].join('\n') + '\n',
      );
    }

    const activeProfileFilter =
      filters.profileKeys === undefined ? '(no filter)' : filters.profileKeys.join(',');

    if (debug) {
      process.stderr.write(
        [
          `debug.query=${JSON.stringify(query)}`,
          `debug.query_instruction=${JSON.stringify(queryInstruction)}`,
          `debug.model_key=${embeddingResult.modelKey}`,
          `debug.dimensions=${embeddingResult.dimensions}`,
          `debug.profile=${activeProfileFilter}`,
          `debug.source_keys=${sourceKeys?.join(',') ?? '(no filter)'}`,
          `debug.record_type_keys=${recordTypeKeys?.join(',') ?? '(no filter)'}`,
          `debug.chunk_type_keys=${chunkTypeKeys?.join(',') ?? '(no filter)'}`,
          `debug.collection_path_prefixes=${collectionExternalPathPrefixes?.join(',') ?? '(no filter)'}`,
          `debug.vector_search_mode=${vectorSearchMode}`,
          `debug.hnsw_ef_search=${vectorSearchSettings.hnswEfSearch ?? '(n/a)'}`,
          `debug.candidate_limit=${vectorSearchSettings.effectiveLimit}`,
          `debug.embedding_ms=${embeddingDurationMs.toFixed(1)}`,
          `debug.search_ms=${searchDurationMs.toFixed(1)}`,
        ].join('\n') + '\n',
      );
    }
  } finally {
    await prisma.$disconnect();
  }
};

const resolveCandidateLimit = (topK: number): number =>
  Math.max(
    MIN_CANDIDATE_LIMIT,
    Math.min(MAX_CANDIDATE_LIMIT, topK * DEFAULT_CANDIDATE_MULTIPLIER),
  );

const buildSearchFilters = (input: {
  readonly sourceKeys: readonly string[] | undefined;
  readonly sourceIds: readonly string[] | undefined;
  readonly recordTypeKeys: readonly string[] | undefined;
  readonly chunkTypeKeys: readonly string[] | undefined;
  readonly collectionExternalPathPrefixes: readonly string[] | undefined;
  readonly profileKeys: readonly string[] | undefined;
  readonly includeProfileFilter: boolean;
  readonly fallbackProfileKey: string;
}): SearchFilters => {
  const resolvedProfileKeys =
    input.profileKeys !== undefined
      ? input.profileKeys
      : input.includeProfileFilter
        ? [input.fallbackProfileKey]
        : undefined;

  return {
    sourceKeys: input.sourceKeys,
    sourceIds: input.sourceIds,
    recordTypeKeys: input.recordTypeKeys,
    chunkTypeKeys: input.chunkTypeKeys,
    collectionExternalPathPrefixes: input.collectionExternalPathPrefixes,
    profileKeys: resolvedProfileKeys,
  };
};

const formatSearchResults = (rows: readonly SearchCandidate[]): string =>
  rows
    .map((row, index) => formatOneResult(row, index + 1))
    .join('\n\n');

const formatOneResult = (row: SearchCandidate, rank: number): string => {
  const chunkTimestamp =
    row.startMs === null ? null : new Date(Number(row.startMs)).toISOString();
  const occurredAt = row.provenance.occurredAt?.toISOString() ?? null;
  const collectionLabel = formatCollectionLabel(row);

  return [
    `TOP ${rank}`,
    `Source: ${row.provenance.source.key} (${row.provenance.source.id})`,
    `Record: ${row.provenance.recordTypeKey} (${row.provenance.recordId})`,
    `Collection: ${collectionLabel}`,
    `Chunk: ${row.chunkTypeKey} / ${row.profileKey} / idx=${row.chunkIndex}`,
    `Timestamp: occurred_at=${occurredAt ?? '(missing)'} chunk_start=${chunkTimestamp ?? '(missing)'}`,
    `Distance: ${row.retrieval.distance.toFixed(6)}`,
    '-----',
    row.chunkText,
    '-----',
  ].join('\n');
};

const formatCollectionLabel = (row: SearchCandidate): string => {
  const collection = row.provenance.collection;

  if (collection === null) {
    return '(none)';
  }

  const titlePart =
    collection.title === null || collection.title.trim().length === 0
      ? null
      : collection.title;
  const pathPart = collection.externalPath ?? collection.externalId ?? collection.id;

  return titlePart === null ? pathPart : `${titlePart} (${pathPart})`;
};

const toJsonSerializableCandidate = (candidate: SearchCandidate): Record<string, unknown> => ({
  textChunkId: candidate.textChunkId,
  chunkTypeKey: candidate.chunkTypeKey,
  profileKey: candidate.profileKey,
  chunkIndex: candidate.chunkIndex,
  chunkText: candidate.chunkText,
  tokenCount: candidate.tokenCount,
  charStart: candidate.charStart,
  charEnd: candidate.charEnd,
  startMs: candidate.startMs === null ? null : String(candidate.startMs),
  endMs: candidate.endMs === null ? null : String(candidate.endMs),
  retrieval: candidate.retrieval,
  provenance: {
    ...candidate.provenance,
    occurredAt: candidate.provenance.occurredAt?.toISOString() ?? null,
  },
});

const checkHasEmbeddings = async (
  prisma: PrismaClient,
  modelKey: string,
  dimensions: number,
): Promise<boolean> => {
  const rows = await prisma.$queryRawUnsafe<
    readonly { readonly count: bigint }[]
  >(
    `SELECT COUNT(*)::bigint AS count FROM chunk_embeddings WHERE model_key = $1::text AND dimensions = $2::int`,
    modelKey,
    dimensions,
  );

  return rows.length > 0 && rows[0].count > 0n;
};

const parseBackendType = (value: string): EmbeddingBackendType => {
  if (value === 'deterministic' || value === 'openai_compatible') {
    return value;
  }

  throw new Error(
    `Invalid embedding backend type "${value}". Expected "openai_compatible" or "deterministic".`,
  );
};

const readBooleanArgWithDefault = (
  args: Map<string, string | boolean>,
  key: string,
  defaultValue: boolean,
): boolean => {
  if (!args.has(key)) {
    return defaultValue;
  }

  return readBooleanArg(args, key);
};

const parseOptionalNumberEnv = (value: string | undefined): number | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const parsed = Number(value);

  if (!Number.isFinite(parsed)) {
    throw new Error(`Invalid numeric env var value "${value}".`);
  }

  return parsed;
};

const parseStringListArg = (
  value: string | undefined,
): readonly string[] | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const parsed = value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const unique = Array.from(new Set(parsed));

  return unique.length === 0 ? undefined : unique;
};

const printHelp = (): void => {
  process.stdout.write(`
Usage:
  pnpm ts:run src/scripts/eval-messenger-query.ts --query=<text> [options]

Options:
  --top-k=<number>                    Number of chunks to print (default: ${DEFAULT_TOP_K})
  --query-instruction=<text>          Query embedding instruction (default: Messenger personal-memory retrieval for instruction-tuned embedding models)
  --json[=true|false]                 Print machine-readable JSON (default: false)
  --profile-key=<value>               Profile used when --filter-by-profile=true (default: ${DEFAULT_PROFILE_KEY})
  --profile-keys=<a,b>                Explicit profile key filter list (overrides --profile-key)
  --filter-by-profile[=true|false]    Enable/disable fallback profile filter (default: true)
  --source-keys=<a,b>                 Optional source key filter (for example: facebook_messenger,roam_research)
  --source-ids=<uuid,uuid>            Optional source id filter
  --record-type-keys=<a,b>            Optional record type filter (for example: messenger_thread_transcript,note_block)
  --chunk-type-keys=<a,b>             Optional chunk type filter (for example: message_window,block_rendered)
  --collection-path-prefixes=<a,b>    Optional collection external_path prefix filters
  --vector-search-mode=<hnsw|exact>   Vector search strategy (default: hnsw)
  --hnsw-ef-search=<number>           Override pgvector hnsw.ef_search (default: min(1000, candidateLimit*5))
  --debug[=true|false]                Print debug info to stderr (default: false)

Embedding options:
  --embedding-backend-type=<openai_compatible|deterministic>
  --embedding-model-key=<value>       (default: ${DEFAULT_MODEL_KEY})
  --embedding-dimensions=<number>
  --embedding-endpoint=<value>        OpenAI-compatible /v1/embeddings URL
  --embedding-batch-size=<number>
  --embedding-concurrency=<number>
  --embedding-retry-attempts=<number>
  --embedding-retry-base-delay-ms=<number>
  --embedding-normalize[=true|false]
  --embedding-document-prefix=<value>
  --embedding-query-prefix=<value>

Example:
  pnpm ts:run src/scripts/eval-messenger-query.ts --query="Where did we agree to meet?" --top-k=3

Cross-source example:
  pnpm ts:run src/scripts/eval-messenger-query.ts --query="packing list" --source-keys=facebook_messenger,roam_research --top-k=5

Messenger-only example:
  pnpm ts:run src/scripts/eval-messenger-query.ts --query="Where did we agree to meet?" --record-type-keys=messenger_thread_transcript --chunk-type-keys=message_window --debug
`);
};

void main();
