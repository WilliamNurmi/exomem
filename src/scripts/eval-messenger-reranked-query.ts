import { PrismaClient } from '@prisma/client';
import { performance } from 'node:perf_hooks';

import { MESSENGER_WINDOW_PROFILES } from '../ingestion/chunking';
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
import { createPgVectorCandidateRetriever, createRerankedSearchService } from '../retrieval';
import { createRerankingFromConfig, RerankingBackendType } from '../retrieval/reranking';
import {
  parseVectorSearchMode,
  resolveVectorSearchSettings,
} from '../retrieval/vector-search';
import { defaultEmbeddingModelName, DEFAULT_SHARED_EMBEDDING_MODEL_NAME } from '../config/shared-parameters';

const DEFAULT_TOP_K = 5;
const DEFAULT_PROFILE_KEY = 'window_200_100';
const DEFAULT_MODEL_KEY = DEFAULT_SHARED_EMBEDDING_MODEL_NAME;
const DEFAULT_RERANK_BACKEND_TYPE: RerankingBackendType = 'http';
const DEFAULT_RERANK_MODEL_KEY = 'Qwen/Qwen3-Reranker-0.6B';
const DEFAULT_RERANK_ENDPOINT = 'http://127.0.0.1:8000/v1/rerank';
const DEFAULT_RERANK_BATCH_SIZE = 8;
const DEFAULT_RERANK_CONCURRENCY = 1;
const DEFAULT_RERANK_RETRY_ATTEMPTS = 1;
const DEFAULT_RERANK_RETRY_BASE_DELAY_MS = 250;
const DEFAULT_RERANK_TIMEOUT_MS = 300_000;

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    printHelp();
    return;
  }

  const query = readStringArg(args, 'query');
  const topK = readNumberArg(args, 'top-k') ?? DEFAULT_TOP_K;
  const profileKey = readStringArg(args, 'profile-key') ?? DEFAULT_PROFILE_KEY;
  const includeAllProfiles = readBooleanArgWithDefault(args, 'include-all-profiles', false);
  const filterByProfile = readBooleanArgWithDefault(args, 'filter-by-profile', true);
  const mode = readStringArg(args, 'mode') ?? 'interactive';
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
  const embeddingNormalize = readBooleanArgWithDefault(args, 'embedding-normalize', true);
  const embeddingDocumentPrefix = readStringArg(args, 'embedding-document-prefix');
  const embeddingQueryPrefix = readStringArg(args, 'embedding-query-prefix');

  const rerankEnabled = readBooleanArgWithDefault(args, 'rerank', true);
  const rerankBackendType = parseRerankingBackendType(
    readStringArg(args, 'rerank-backend-type') ?? DEFAULT_RERANK_BACKEND_TYPE,
  );
  const rerankModelKey =
    readStringArg(args, 'rerank-model-key') ??
    process.env.RERANK_MODEL_NAME ??
    DEFAULT_RERANK_MODEL_KEY;
  const rerankEndpoint =
    readStringArg(args, 'rerank-endpoint') ??
    process.env.RERANK_ENDPOINT ??
    DEFAULT_RERANK_ENDPOINT;
  const rerankApiKey = process.env.RERANK_API_KEY;
  const rerankBatchSize = readNumberArg(args, 'rerank-batch-size') ?? DEFAULT_RERANK_BATCH_SIZE;
  const rerankConcurrency = readNumberArg(args, 'rerank-concurrency') ?? DEFAULT_RERANK_CONCURRENCY;
  const rerankRetryAttempts =
    readNumberArg(args, 'rerank-retry-attempts') ?? DEFAULT_RERANK_RETRY_ATTEMPTS;
  const rerankRetryBaseDelayMs =
    readNumberArg(args, 'rerank-retry-base-delay-ms') ?? DEFAULT_RERANK_RETRY_BASE_DELAY_MS;
  const rerankTimeoutMs = readNumberArg(args, 'rerank-timeout-ms') ?? DEFAULT_RERANK_TIMEOUT_MS;
  const rerankScoreNormalization =
    readStringArg(args, 'rerank-score-normalization') ?? 'min_max';

  const candidateLimit = readNumberArg(args, 'candidate-limit') ?? 40;
  const perProfileCandidateLimit = readNumberArg(args, 'per-profile-candidate-limit') ?? 20;
  const rerankLimit = readNumberArg(args, 'rerank-limit') ?? 40;
  const resultLimit = topK;

  const profileKeys = includeAllProfiles
    ? MESSENGER_WINDOW_PROFILES.map((profile) => profile.profileKey)
    : filterByProfile
      ? [profileKey]
      : undefined;

  const vectorLimit =
    profileKeys === undefined || profileKeys.length <= 1
      ? candidateLimit
      : perProfileCandidateLimit;
  const vectorSearchSettings = resolveVectorSearchSettings({
    mode: vectorSearchMode,
    requestedLimit: vectorLimit,
    hnswEfSearchOverride,
  });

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

  const candidateRetriever = createPgVectorCandidateRetriever(prisma, {
    vectorSearch: {
      mode: vectorSearchMode,
      hnswEfSearchOverride,
    },
  });
  const reranking =
    !rerankEnabled
      ? undefined
      : createRerankingFromConfig({
          backendType: rerankBackendType,
          modelKey: rerankModelKey,
          endpoint: rerankBackendType === 'http' ? rerankEndpoint : undefined,
          apiKey: rerankBackendType === 'http' ? rerankApiKey : undefined,
          timeoutMs: rerankTimeoutMs,
          batchSize: rerankBatchSize,
          concurrency: rerankConcurrency,
          retryMaxAttempts: rerankRetryAttempts,
          retryBaseDelayMs: rerankRetryBaseDelayMs,
          scoreNormalization: parseScoreNormalization(rerankScoreNormalization),
        });

  const searchService = createRerankedSearchService({
    candidateRetriever,
    vectorizationService: vectorization.service,
    rerankingService: reranking?.service,
    rerankScoreNormalization: reranking?.scoreNormalization ?? 'min_max',
    reciprocalRankFusionK: 60,
    defaultPerProfileCandidateLimit: perProfileCandidateLimit,
    defaultCandidateLimit: candidateLimit,
    defaultRerankLimit: rerankLimit,
    defaultResultLimit: resultLimit,
    blend: {
      minRerankWeight: 0.2,
      maxRerankWeight: 0.7,
    },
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

    const startedAtMs = performance.now();
    const response = await searchService.search({
      queryText: query,
      queryInstruction,
      mode: parseSearchMode(mode),
      filters: {
        recordTypeKeys: ['messenger_thread_transcript'],
        chunkTypeKeys: ['message_window'],
        profileKeys,
      },
      limits: {
        candidateLimit,
        perProfileCandidateLimit: profileKeys === undefined ? undefined : perProfileCandidateLimit,
        rerankLimit,
        resultLimit,
      },
    });
    const durationMs = performance.now() - startedAtMs;

    if (outputJson) {
      process.stdout.write(`${JSON.stringify({ durationMs, response }, null, 2)}\n`);
      return;
    }

    process.stdout.write(`${formatSearchResponse(response)}\n`);

    if (debug) {
      process.stderr.write(
        [
          `debug.query=${JSON.stringify(query)}`,
          `debug.query_instruction=${JSON.stringify(queryInstruction)}`,
          `debug.mode=${mode}`,
          `debug.model_key=${response.modelKey}`,
          `debug.dimensions=${response.dimensions}`,
          `debug.profile_keys=${profileKeys === undefined ? '(no filter)' : profileKeys.join(',')}`,
          `debug.vector_search_mode=${vectorSearchMode}`,
          `debug.vector_limit=${vectorLimit}`,
          `debug.hnsw_ef_search=${vectorSearchSettings.hnswEfSearch ?? '(n/a)'}`,
          `debug.rerank_enabled=${rerankEnabled}`,
          `debug.total_ms=${durationMs.toFixed(1)}`,
          `debug.candidates=${response.candidateCount}`,
          `debug.reranked=${response.rerankedCount}`,
        ].join('\n') + '\n',
      );
    }
  } finally {
    await prisma.$disconnect();
  }
};

const formatSearchResponse = (response: {
  readonly results: readonly {
    readonly rank: number;
    readonly candidate: {
      readonly profileKey: string | null;
      readonly chunkText: string;
      readonly startMs: bigint | null;
      readonly retrieval: { readonly distance: number };
      readonly provenance: {
        readonly collection: { readonly title: string | null; readonly externalId: string | null } | null;
      };
    };
    readonly scores: {
      readonly blendedScore: number;
      readonly retrievalNormalizedScore: number;
      readonly rerankScore: number | null;
    };
  }[];
}): string =>
  response.results
    .map((row) => formatOneResult(row))
    .join('\n\n');

const formatOneResult = (row: {
  readonly rank: number;
  readonly candidate: {
    readonly profileKey: string | null;
    readonly chunkText: string;
    readonly startMs: bigint | null;
    readonly retrieval: { readonly distance: number };
    readonly provenance: {
      readonly collection: { readonly title: string | null; readonly externalId: string | null } | null;
    };
  };
  readonly scores: {
    readonly blendedScore: number;
    readonly retrievalNormalizedScore: number;
    readonly rerankScore: number | null;
  };
}): string => {
  const timestamp =
    row.candidate.startMs === null
      ? null
      : new Date(Number(row.candidate.startMs)).toISOString();
  const threadTitle = row.candidate.provenance.collection?.title ?? null;
  const threadPath = row.candidate.provenance.collection?.externalId ?? null;
  const threadLabel = threadPath === null ? '(missing thread)' : formatThreadLabel(threadTitle, threadPath);

  return [
    `TOP ${row.rank}`,
    `Thread: ${threadLabel}`,
    `Timestamp: ${timestamp ?? '(missing)'}`,
    `Profile: ${row.candidate.profileKey ?? '(none)'}`,
    `Score: blended=${row.scores.blendedScore.toFixed(4)} retrieval=${row.scores.retrievalNormalizedScore.toFixed(4)} rerank=${row.scores.rerankScore === null ? '(none)' : row.scores.rerankScore.toFixed(4)}`,
    `Distance: ${row.candidate.retrieval.distance.toFixed(6)}`,
    '-----',
    row.candidate.chunkText,
    '-----',
  ].join('\n');
};

const formatThreadLabel = (title: string | null, threadPath: string): string =>
  title === null || title.trim().length === 0 ? threadPath : `${title} (${threadPath})`;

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

const parseRerankingBackendType = (value: string): RerankingBackendType => {
  if (value === 'deterministic' || value === 'http') {
    return value;
  }

  throw new Error(
    `Invalid reranking backend type "${value}". Expected "http" or "deterministic".`,
  );
};

const parseScoreNormalization = (
  value: string,
): 'none' | 'min_max' => {
  if (value === 'none' || value === 'min_max') {
    return value;
  }

  throw new Error(
    `Invalid rerank score normalization "${value}". Expected "none" or "min_max".`,
  );
};

const parseSearchMode = (
  value: string,
): 'interactive' | 'strict' => {
  if (value === 'interactive' || value === 'strict') {
    return value;
  }

  throw new Error(`Invalid mode "${value}". Expected "interactive" or "strict".`);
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

const printHelp = (): void => {
  process.stdout.write(`
Usage:
  pnpm ts:run src/scripts/eval-messenger-reranked-query.ts --query=<text> [options]

Options:
  --top-k=<number>                    Number of chunks to print (default: ${DEFAULT_TOP_K})
  --query-instruction=<text>          Query embedding instruction (default: Messenger personal-memory retrieval for instruction-tuned embedding models)
  --mode=<interactive|strict>         Fail-open vs fail-fast on reranker errors (default: interactive)
  --json[=true|false]                 Output JSON response (default: false)
  --debug[=true|false]                Print debug info to stderr (default: false)

Messenger chunk options:
  --profile-key=<value>               Profile to filter by (default: ${DEFAULT_PROFILE_KEY})
  --filter-by-profile[=true|false]    Enable/disable profile filter (default: true)
  --include-all-profiles[=true|false] Search across all messenger profiles (default: false)

Retrieval limits:
  --candidate-limit=<number>          Fused candidate cap before reranking (default: 40)
  --per-profile-candidate-limit=<n>   Candidate cap per profile when profile filter is on (default: 20)
  --rerank-limit=<number>             How many candidates to rerank (default: 40)

Vector search options:
  --vector-search-mode=<hnsw|exact>   Vector search strategy (default: hnsw)
  --hnsw-ef-search=<number>           Override pgvector hnsw.ef_search (default: min(1000, vectorLimit*5))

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

Reranking options:
  --rerank[=true|false]               Enable reranking (default: true)
  --rerank-backend-type=<deterministic|http> (default: ${DEFAULT_RERANK_BACKEND_TYPE})
  --rerank-model-key=<value>          (default: env RERANK_MODEL_NAME or ${DEFAULT_RERANK_MODEL_KEY})
  --rerank-endpoint=<value>           HTTP rerank URL (default: env RERANK_ENDPOINT or ${DEFAULT_RERANK_ENDPOINT})
  --rerank-timeout-ms=<number>        HTTP timeout in ms (0 disables; default: ${DEFAULT_RERANK_TIMEOUT_MS})
  --rerank-score-normalization=<none|min_max> (default: min_max)
  --rerank-batch-size=<number>        (default: ${DEFAULT_RERANK_BATCH_SIZE})
  --rerank-concurrency=<number>       (default: ${DEFAULT_RERANK_CONCURRENCY})
  --rerank-retry-attempts=<number>    (default: ${DEFAULT_RERANK_RETRY_ATTEMPTS})
  --rerank-retry-base-delay-ms=<number> (default: ${DEFAULT_RERANK_RETRY_BASE_DELAY_MS})

Example:
  pnpm ts:run src/scripts/eval-messenger-reranked-query.ts --query="Where did we agree to meet?" --top-k=5 --include-all-profiles
`);
};

void main();
