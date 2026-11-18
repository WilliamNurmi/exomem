import { PrismaClient } from '@prisma/client';
import { performance } from 'node:perf_hooks';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, parse, resolve } from 'node:path';

import { readBooleanArg, readNumberArg, readStringArg, parseCliArgs } from '../ingestion/core/cli';
import { createMessengerChunkLayers } from '../ingestion/chunking';
import {
  createVectorizationFromConfig,
  DEFAULT_MESSENGER_QUERY_INSTRUCTION,
  normalizeQueryInstruction,
  resolveDefaultQueryInstructionForModel,
} from '../ingestion/vectorization';
import type { EmbeddingBackendType } from '../ingestion/vectorization';
import { resolveEmbeddingDimensions } from '../ingestion/vectorization/model-dimensions';
import { createPgVectorCandidateRetriever, createRerankedSearchService } from '../retrieval';
import type { RerankedSearchService } from '../retrieval';
import { createRerankingFromConfig, RerankingBackendType } from '../retrieval/reranking';
import {
  parseVectorSearchMode,
  resolveVectorSearchSettings,
  VectorSearchMode,
} from '../retrieval/vector-search';
import { defaultEmbeddingModelName } from '../config/shared-parameters';

interface EvalQueryFile {
  readonly version: number;
  readonly generatedAt?: string;
  readonly notes?: string;
  readonly queries: readonly EvalQuery[];
}

interface EvalQuery {
  readonly id: string;
  readonly text: string;
  readonly queryInstruction?: string;
  readonly expectedThreadPaths: readonly string[];
  readonly targetMessage?: TargetMessagePointer;
  readonly targetMessageAlternates?: readonly TargetMessagePointer[];
}

interface TargetMessagePointer {
  readonly sourceRecordVersionId: string;
  readonly sourceMessageKey?: string;
  readonly occurredAtIso?: string;
  readonly senderDisplayName?: string;
  readonly matchPattern?: string;
}

interface SearchRow {
  readonly rank: number;
  readonly textChunkId: string;
  readonly threadPath: string;
  readonly threadTitle: string | null;
  readonly profileKey: string | null;
  readonly distance: number;
  readonly blendedScore?: number;
  readonly retrievalNormalizedScore?: number;
  readonly rerankScore?: number | null;
}

interface EmbeddedQuery {
  readonly query: EvalQuery;
  readonly vector: readonly number[];
  readonly durationMs: number;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly queryInstruction?: string;
}

interface LatencyStats {
  readonly count: number;
  readonly averageMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

interface MetricsRow {
  readonly queryCount: number;
  readonly positiveQueryCount: number;
  readonly negativeQueryCount: number;
  readonly recallAt10: number;
  readonly recallAt20: number;
  readonly precisionAt10: number;
  readonly mrrAt10: number;
  readonly ndcgAt10: number;
  readonly negativeTop1FalsePositiveRate: number;
  readonly negativeTop1AverageSimilarity: number;
}

interface ProfileReport {
  readonly profileKey: string;
  readonly topK: number;
  readonly negativeSimilarityThreshold: number;
  readonly metrics: MetricsRow;
  readonly queryOutcomes: readonly QueryOutcome[];
  readonly latencyStages: {
    readonly embedding: LatencyStats;
    readonly retrieval: LatencyStats;
    readonly rerank: LatencyStats;
    readonly total: LatencyStats;
  };
}

interface QueryOutcome {
  readonly queryId: string;
  readonly expectedThreadPaths: readonly string[];
  readonly relevanceMode: 'message' | 'thread';
  readonly firstRelevantRank: number | null;
  readonly hitAt10: boolean;
  readonly hitAt20: boolean;
  readonly relevantCountAt10: number;
  readonly top1ThreadPath: string | null;
  readonly top1ThreadTitle: string | null;
  readonly top1Similarity: number | null;
  readonly topResultsPreview: readonly {
    readonly rank: number;
    readonly threadPath: string;
    readonly threadTitle: string | null;
    readonly distance: number;
    readonly similarity: number;
    readonly blendedScore?: number;
    readonly retrievalNormalizedScore?: number;
    readonly rerankScore?: number | null;
  }[];
}

const REPO_ROOT = resolve(__dirname, '..', '..');
const DEFAULT_LOCAL_EVAL_DIR = resolve(REPO_ROOT, 'local', 'eval');
const DEFAULT_LOCAL_QUERY_FILE_PATH = resolve(
  DEFAULT_LOCAL_EVAL_DIR,
  'messenger-retrieval-eval-queries.json',
);
const DEFAULT_EXAMPLE_QUERY_FILE_PATH = resolve(
  __dirname,
  'messenger-retrieval-eval-queries.example.json',
);
const DEFAULT_LOCAL_ANN_REPORT_PATH = resolve(
  DEFAULT_LOCAL_EVAL_DIR,
  'messenger-retrieval-eval-report.json',
);
const DEFAULT_LOCAL_RERANK_REPORT_PATH = resolve(
  DEFAULT_LOCAL_EVAL_DIR,
  'messenger-retrieval-rerank-eval-report.json',
);

const DEFAULT_ANN_REPORT_FILE_BASE_NAME = 'messenger-retrieval-eval-report.json';
const DEFAULT_RERANK_REPORT_FILE_BASE_NAME = 'messenger-retrieval-rerank-eval-report.json';
const DEFAULT_RERANK_BACKEND_TYPE: RerankingBackendType = 'http';
const DEFAULT_RERANK_MODEL_KEY = 'Qwen/Qwen3-Reranker-0.6B';
const DEFAULT_RERANK_ENDPOINT = 'http://127.0.0.1:8000/v1/rerank';
const DEFAULT_RERANK_BATCH_SIZE = 8;
const DEFAULT_RERANK_CONCURRENCY = 1;
const DEFAULT_RERANK_RETRY_ATTEMPTS = 1;
const DEFAULT_RERANK_RETRY_BASE_DELAY_MS = 250;
const DEFAULT_RERANK_TIMEOUT_MS = 300_000;
const VECTOR_SEARCH_TRANSACTION_TIMEOUT_MS = 300_000;
const VECTOR_SEARCH_TRANSACTION_MAX_WAIT_MS = 30_000;

const PROFILE_KEY_ALL = '__all__';
const PROFILE_KEY_MULTI_PROFILE = '__multi_profile__';

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    printHelp();
    return;
  }

  const rerankEnabled = readBooleanArgWithDefault(args, 'rerank', false);

  const explicitQueriesFile = readStringArg(args, 'queries-file');
  const queriesFilePath = resolve(
    process.cwd(),
    explicitQueriesFile ??
      (existsSync(DEFAULT_LOCAL_QUERY_FILE_PATH)
        ? DEFAULT_LOCAL_QUERY_FILE_PATH
        : DEFAULT_EXAMPLE_QUERY_FILE_PATH),
  );
  const outPath = resolve(process.cwd(), resolveDefaultReportPath(args, { rerankEnabled }));
  const topK = readNumberArg(args, 'top-k') ?? 20;
  const includeAllProfiles = readBooleanArg(args, 'include-all-profiles');
  const negativeSimilarityThreshold =
    readNumberArg(args, 'negative-sim-threshold') ?? 0.35;
  const vectorSearchMode = parseVectorSearchMode(
    readStringArg(args, 'vector-search-mode') ?? 'hnsw',
  );
  const hnswEfSearchOverride = readNumberArg(args, 'hnsw-ef-search');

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
  const rerankScoreNormalization = parseScoreNormalization(
    readStringArg(args, 'rerank-score-normalization') ?? 'min_max',
  );

  const candidateLimit = readNumberArg(args, 'candidate-limit') ?? 40;
  const perProfileCandidateLimit = readNumberArg(args, 'per-profile-candidate-limit') ?? 20;
  const rerankLimit = readNumberArg(args, 'rerank-limit') ?? candidateLimit;
  const reciprocalRankFusionK = readNumberArg(args, 'rrf-k') ?? 60;
  const minRerankWeight = readNumberArg(args, 'min-rerank-weight') ?? 0.2;
  const maxRerankWeight = readNumberArg(args, 'max-rerank-weight') ?? 0.7;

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
  const embeddingBatchSize = readNumberArg(args, 'embedding-batch-size') ?? 32;
  const embeddingConcurrency = readNumberArg(args, 'embedding-concurrency') ?? 4;
  const embeddingRetryAttempts = readNumberArg(args, 'embedding-retry-attempts') ?? 3;
  const embeddingRetryBaseDelayMs =
    readNumberArg(args, 'embedding-retry-base-delay-ms') ?? 250;
  const embeddingNormalize = readBooleanArgWithDefault(args, 'embedding-normalize', true);
  const embeddingDocumentPrefix = readStringArg(args, 'embedding-document-prefix');
  const embeddingQueryPrefix = readStringArg(args, 'embedding-query-prefix');
  const defaultQueryInstruction =
    normalizeQueryInstruction(readStringArg(args, 'query-instruction')) ??
    (resolveDefaultQueryInstructionForModel(embeddingModelKey) === undefined
      ? undefined
      : DEFAULT_MESSENGER_QUERY_INSTRUCTION);

  if (topK <= 0) {
    throw new Error('--top-k must be greater than 0.');
  }

  if (negativeSimilarityThreshold < -1 || negativeSimilarityThreshold > 1) {
    throw new Error('--negative-sim-threshold must be between -1 and 1.');
  }

  if (rerankEnabled) {
    if (!Number.isInteger(candidateLimit) || candidateLimit <= 0) {
      throw new Error('--candidate-limit must be a positive integer when --rerank is enabled.');
    }

    if (!Number.isInteger(perProfileCandidateLimit) || perProfileCandidateLimit <= 0) {
      throw new Error(
        '--per-profile-candidate-limit must be a positive integer when --rerank is enabled.',
      );
    }

    if (!Number.isInteger(rerankLimit) || rerankLimit <= 0) {
      throw new Error('--rerank-limit must be a positive integer when --rerank is enabled.');
    }

    if (rerankLimit > candidateLimit) {
      throw new Error('--rerank-limit must be <= --candidate-limit when --rerank is enabled.');
    }

    if (candidateLimit < topK) {
      throw new Error('--candidate-limit must be >= --top-k when --rerank is enabled.');
    }

    if (!Number.isFinite(reciprocalRankFusionK) || reciprocalRankFusionK <= 0) {
      throw new Error('--rrf-k must be a finite number greater than zero.');
    }

    if (!Number.isFinite(minRerankWeight) || minRerankWeight < 0 || minRerankWeight > 1) {
      throw new Error('--min-rerank-weight must be between 0 and 1.');
    }

    if (!Number.isFinite(maxRerankWeight) || maxRerankWeight < 0 || maxRerankWeight > 1) {
      throw new Error('--max-rerank-weight must be between 0 and 1.');
    }

    if (minRerankWeight > maxRerankWeight) {
      throw new Error('--min-rerank-weight must be <= --max-rerank-weight.');
    }
  }

  const annCandidateLimit = Math.max(topK, topK * 10);
  const annVectorSearchSettings = resolveVectorSearchSettings({
    mode: vectorSearchMode,
    requestedLimit: annCandidateLimit,
    hnswEfSearchOverride,
  });
  const rerankVectorSearchSettings = resolveVectorSearchSettings({
    mode: vectorSearchMode,
    requestedLimit: candidateLimit,
    hnswEfSearchOverride,
  });
  const rerankPerProfileVectorSearchSettings = resolveVectorSearchSettings({
    mode: vectorSearchMode,
    requestedLimit: perProfileCandidateLimit,
    hnswEfSearchOverride,
  });

  const loadedQueryFile = loadQueryFile(queriesFilePath);
  const queryFile = loadedQueryFile.file;
  const queries = queryFile.queries;
  const queryFileChecksum = loadedQueryFile.sha256;
  const queryFileSnapshotPath = snapshotFileToExperimentInputsDir({
    sourcePath: queriesFilePath,
    content: loadedQueryFile.rawJson,
    sha256: queryFileChecksum,
  });

  if (queries.length === 0) {
    throw new Error(`No queries found in ${queriesFilePath}.`);
  }

  const profileKeys = collectProfileKeys({
    includeAllProfiles,
    includeMultiProfileFusion: rerankEnabled && includeAllProfiles,
  });
  const individualProfileKeys = profileKeys.filter(
    (key) => key !== PROFILE_KEY_ALL && key !== PROFILE_KEY_MULTI_PROFILE,
  );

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
    const embeddedQueries = await queries.reduce<Promise<readonly EmbeddedQuery[]>>(
      async (promise, query) => {
        const accumulated = await promise;
        const queryInstruction =
          query.queryInstruction ?? defaultQueryInstruction;
        const startedAtMs = performance.now();
        const result = await vectorization.service.vectorize({
          inputKind: 'query',
          texts: [query.text],
          queryInstruction,
        });
        const durationMs = performance.now() - startedAtMs;

        return [
          ...accumulated,
          {
            query,
            vector: result.vectors[0],
            durationMs,
            modelKey: result.modelKey,
            dimensions: result.dimensions,
            queryInstruction,
          },
        ];
      },
      Promise.resolve([]),
    );
    const embeddingLatency = computeLatencyStats(
      embeddedQueries.map((row) => row.durationMs),
    );
    const effectiveModelKey = embeddedQueries[0].modelKey;
    const effectiveDimensions = embeddedQueries[0].dimensions;
    const embeddingMismatch = embeddedQueries.some(
      (row) =>
        row.modelKey !== effectiveModelKey || row.dimensions !== effectiveDimensions,
    );

    if (embeddingMismatch) {
      throw new Error(
        'Embedded queries returned inconsistent modelKey/dimensions; aborting eval.',
      );
    }

    const hasEmbeddings = await checkHasEmbeddings(
      prisma,
      effectiveModelKey,
      effectiveDimensions,
    );

    if (!hasEmbeddings) {
      throw new Error(
        `No embeddings found for model "${effectiveModelKey}" (dimensions=${effectiveDimensions}). Re-ingest with matching embedding config first.`,
      );
    }

    const rerankedSearchService = !rerankEnabled
      ? null
      : (() => {
          const candidateRetriever = createPgVectorCandidateRetriever(prisma, {
            vectorSearch: {
              mode: vectorSearchMode,
              hnswEfSearchOverride,
            },
          });

          const reranking = createRerankingFromConfig({
            backendType: rerankBackendType,
            modelKey: rerankModelKey,
            endpoint: rerankBackendType === 'http' ? rerankEndpoint : undefined,
            apiKey: rerankBackendType === 'http' ? rerankApiKey : undefined,
            timeoutMs: rerankTimeoutMs,
            batchSize: rerankBatchSize,
            concurrency: rerankConcurrency,
            retryMaxAttempts: rerankRetryAttempts,
            retryBaseDelayMs: rerankRetryBaseDelayMs,
            scoreNormalization: rerankScoreNormalization,
          });

          return createRerankedSearchService({
            candidateRetriever,
            vectorizationService: vectorization.service,
            rerankingService: reranking.service,
            rerankScoreNormalization,
            reciprocalRankFusionK,
            defaultPerProfileCandidateLimit: perProfileCandidateLimit,
            defaultCandidateLimit: candidateLimit,
            defaultRerankLimit: rerankLimit,
            defaultResultLimit: topK,
            blend: {
              minRerankWeight,
              maxRerankWeight,
            },
          });
        })();

    const report = await profileKeys.reduce<Promise<readonly ProfileReport[]>>(
      async (promise, profileKey) => {
        const accumulated = await promise;
        const profileReport =
          rerankedSearchService === null
            ? await evaluateProfile({
                prisma,
                profileKey,
                topK,
                negativeSimilarityThreshold,
                embeddedQueries,
                embeddingLatency,
                modelKey: effectiveModelKey,
                dimensions: effectiveDimensions,
                vectorSearchMode,
                hnswEfSearchOverride,
              })
            : await evaluateProfileReranked({
                prisma,
                profileKey,
                topK,
                negativeSimilarityThreshold,
                embeddedQueries,
                embeddingLatency,
                searchService: rerankedSearchService,
                candidateLimit,
                perProfileCandidateLimit,
                rerankLimit,
                profileKeysForMultiProfile: individualProfileKeys,
              });

        return [...accumulated, profileReport];
      },
      Promise.resolve([]),
    );

    const payload = {
      generatedAt: new Date().toISOString(),
      pipeline: {
        type: rerankEnabled ? 'reranked' : 'ann',
      },
      experimentRun: {
        experimentKey: process.env.EXOMEM_EXPERIMENT_KEY ?? null,
        runId: process.env.EXOMEM_RUN_ID ?? null,
        runUid: process.env.EXOMEM_RUN_UID ?? null,
      },
      queryFile: {
        path: queriesFilePath,
        version: queryFile.version,
        generatedAt: queryFile.generatedAt,
        sha256: queryFileChecksum,
        snapshotPath: queryFileSnapshotPath,
      },
      embedding: {
        backendType: embeddingBackendType,
        modelKey: effectiveModelKey,
        dimensions: effectiveDimensions,
        endpoint: embeddingBackendType === 'openai_compatible' ? embeddingEndpoint : undefined,
        defaultQueryInstruction,
        normalizeVectors: embeddingNormalize,
        batchSize: embeddingBatchSize,
        concurrency: embeddingConcurrency,
      },
      retrieval: rerankEnabled
        ? {
            vectorSearchMode,
            candidateLimit,
            perProfileCandidateLimit,
            rerankLimit,
            resultLimit: topK,
            hnswEfSearchSingleProfile: rerankVectorSearchSettings.hnswEfSearch,
            effectiveCandidateLimitSingleProfile: rerankVectorSearchSettings.effectiveLimit,
            hnswEfSearchPerProfile: rerankPerProfileVectorSearchSettings.hnswEfSearch,
            effectiveCandidateLimitPerProfile: rerankPerProfileVectorSearchSettings.effectiveLimit,
          }
        : {
            vectorSearchMode,
            candidateLimit: annCandidateLimit,
            hnswEfSearch: annVectorSearchSettings.hnswEfSearch,
            effectiveCandidateLimit: annVectorSearchSettings.effectiveLimit,
          },
      reranking: !rerankEnabled
        ? null
        : {
            backendType: rerankBackendType,
            modelKey: rerankModelKey,
            endpoint: rerankBackendType === 'http' ? rerankEndpoint : null,
            batchSize: rerankBatchSize,
            concurrency: rerankConcurrency,
            retryMaxAttempts: rerankRetryAttempts,
            retryBaseDelayMs: rerankRetryBaseDelayMs,
            timeoutMs: rerankTimeoutMs,
            scoreNormalization: rerankScoreNormalization,
            reciprocalRankFusionK,
            blend: {
              minRerankWeight,
              maxRerankWeight,
            },
          },
      profiles: report,
    };

    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(payload, null, 2) + '\n', 'utf8');
    process.stdout.write(
      `Messenger retrieval eval (${rerankEnabled ? 'reranked' : 'ann'}) complete. Wrote report to ${outPath}\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
};

const evaluateProfile = async (options: {
  readonly prisma: PrismaClient;
  readonly profileKey: string;
  readonly topK: number;
  readonly negativeSimilarityThreshold: number;
  readonly embeddedQueries: readonly EmbeddedQuery[];
  readonly modelKey: string;
  readonly dimensions: number;
  readonly embeddingLatency: LatencyStats;
  readonly vectorSearchMode: VectorSearchMode;
  readonly hnswEfSearchOverride: number | undefined;
}): Promise<ProfileReport> => {
  const searchDurationsMs: number[] = [];
  const totalDurationsMs: number[] = [];
  const previewCount = Math.min(5, options.topK);

  const results = await options.embeddedQueries.reduce<
    Promise<
      readonly {
        readonly query: EvalQuery;
        readonly rows: readonly SearchRow[];
        readonly similarityTop1: number | null;
        readonly relevanceMode: 'message' | 'thread';
        readonly firstRelevantRank: number | null;
        readonly relevantCountAt10: number;
        readonly relevantCountAt20: number;
        readonly ndcgAt10: number;
      }[]
    >
  >(
    async (promise, embedded) => {
      const accumulated = await promise;
      const vectorLiteral = toHalfvecLiteral(embedded.vector);
      const startedAtMs = performance.now();
      const rows = await runVectorSearch({
        prisma: options.prisma,
        vectorLiteral,
        modelKey: options.modelKey,
        dimensions: options.dimensions,
        profileKey: options.profileKey,
        topK: options.topK,
        vectorSearchMode: options.vectorSearchMode,
        hnswEfSearchOverride: options.hnswEfSearchOverride,
      });
      const durationMs = performance.now() - startedAtMs;
      searchDurationsMs.push(durationMs);
      totalDurationsMs.push(durationMs + embedded.durationMs);

      const similarityTop1 =
        rows.length === 0 ? null : Math.max(-1, Math.min(1, 1 - rows[0].distance));

      const relevance = await computeRelevanceStats({
        prisma: options.prisma,
        query: embedded.query,
        rows,
      });

      return [
        ...accumulated,
        {
          query: embedded.query,
          rows,
          similarityTop1,
          ...relevance,
        },
      ];
    },
    Promise.resolve([]),
  );

  const metrics = computeMetrics({
    results,
    topK: options.topK,
    negativeSimilarityThreshold: options.negativeSimilarityThreshold,
  });

  const queryOutcomes = results.map<QueryOutcome>((item) => {
    const top1 = item.rows.length === 0 ? null : item.rows[0];
    const topResultsPreview = item.rows.slice(0, previewCount).map((row) => ({
      rank: row.rank,
      threadPath: row.threadPath,
      threadTitle: row.threadTitle,
      distance: row.distance,
      similarity: Math.max(-1, Math.min(1, 1 - row.distance)),
      blendedScore: row.blendedScore,
      retrievalNormalizedScore: row.retrievalNormalizedScore,
      rerankScore: row.rerankScore,
    }));

    return {
      queryId: item.query.id,
      expectedThreadPaths: item.query.expectedThreadPaths,
      relevanceMode: item.relevanceMode,
      firstRelevantRank: item.firstRelevantRank,
      hitAt10: item.firstRelevantRank !== null && item.firstRelevantRank <= 10,
      hitAt20: item.firstRelevantRank !== null && item.firstRelevantRank <= 20,
      relevantCountAt10: item.relevantCountAt10,
      top1ThreadPath: top1?.threadPath ?? null,
      top1ThreadTitle: top1?.threadTitle ?? null,
      top1Similarity: item.similarityTop1,
      topResultsPreview,
    };
  });

  return {
    profileKey: options.profileKey,
    topK: options.topK,
    negativeSimilarityThreshold: options.negativeSimilarityThreshold,
    metrics,
    queryOutcomes,
    latencyStages: {
      embedding: options.embeddingLatency,
      retrieval: computeLatencyStats(searchDurationsMs),
      rerank: computeLatencyStats([]),
      total: computeLatencyStats(totalDurationsMs),
    },
  };
};

const evaluateProfileReranked = async (options: {
  readonly prisma: PrismaClient;
  readonly profileKey: string;
  readonly topK: number;
  readonly negativeSimilarityThreshold: number;
  readonly embeddedQueries: readonly EmbeddedQuery[];
  readonly embeddingLatency: LatencyStats;
  readonly searchService: RerankedSearchService;
  readonly candidateLimit: number;
  readonly perProfileCandidateLimit: number;
  readonly rerankLimit: number;
  readonly profileKeysForMultiProfile: readonly string[];
}): Promise<ProfileReport> => {
  const retrievalDurationsMs: number[] = [];
  const rerankDurationsMs: number[] = [];
  const totalDurationsMs: number[] = [];
  const previewCount = Math.min(5, options.topK);

  const resolvedProfileKeys = resolveRerankedProfileKeys({
    profileKey: options.profileKey,
    multiProfileKeys: options.profileKeysForMultiProfile,
  });

  const results = await options.embeddedQueries.reduce<
    Promise<
      readonly {
        readonly query: EvalQuery;
        readonly rows: readonly SearchRow[];
        readonly similarityTop1: number | null;
        readonly relevanceMode: 'message' | 'thread';
        readonly firstRelevantRank: number | null;
        readonly relevantCountAt10: number;
        readonly relevantCountAt20: number;
        readonly ndcgAt10: number;
      }[]
    >
  >(
    async (promise, embedded) => {
      const accumulated = await promise;
      const response = await options.searchService.search({
        queryText: embedded.query.text,
        queryEmbedding: {
          vector: embedded.vector,
          modelKey: embedded.modelKey,
          dimensions: embedded.dimensions,
        },
        mode: 'strict',
        filters: {
          recordTypeKeys: ['messenger_thread_transcript'],
          chunkTypeKeys: ['message_window'],
          ...(resolvedProfileKeys === undefined ? {} : { profileKeys: resolvedProfileKeys }),
        },
        limits: {
          candidateLimit: options.candidateLimit,
          perProfileCandidateLimit: options.perProfileCandidateLimit,
          rerankLimit: options.rerankLimit,
          resultLimit: options.topK,
        },
      });

      retrievalDurationsMs.push(response.timingsMs.candidateRetrievalMs);
      rerankDurationsMs.push(response.timingsMs.rerankingMs);
      totalDurationsMs.push(embedded.durationMs + response.timingsMs.totalMs);

      const rows = response.results.map<SearchRow>((row) => {
        const threadPath = row.candidate.provenance.collection?.externalId;

        if (typeof threadPath !== 'string' || threadPath.trim().length === 0) {
          throw new Error(
            `Missing Messenger threadPath for chunk "${row.candidate.textChunkId}" (recordId="${row.candidate.provenance.recordId}", recordType="${row.candidate.provenance.recordTypeKey}").`,
          );
        }

        return {
          rank: row.rank,
          textChunkId: row.candidate.textChunkId,
          threadPath,
          threadTitle: row.candidate.provenance.collection?.title ?? null,
          profileKey: row.candidate.profileKey,
          distance: row.candidate.retrieval.distance,
          blendedScore: row.scores.blendedScore,
          retrievalNormalizedScore: row.scores.retrievalNormalizedScore,
          rerankScore: row.scores.rerankScore,
        };
      });

      const similarityTop1 =
        rows.length === 0 ? null : Math.max(-1, Math.min(1, 1 - rows[0].distance));

      const relevance = await computeRelevanceStats({
        prisma: options.prisma,
        query: embedded.query,
        rows,
      });

      return [
        ...accumulated,
        {
          query: embedded.query,
          rows,
          similarityTop1,
          ...relevance,
        },
      ];
    },
    Promise.resolve([]),
  );

  const metrics = computeMetrics({
    results,
    topK: options.topK,
    negativeSimilarityThreshold: options.negativeSimilarityThreshold,
  });

  const queryOutcomes = results.map<QueryOutcome>((item) => {
    const top1 = item.rows.length === 0 ? null : item.rows[0];
    const topResultsPreview = item.rows.slice(0, previewCount).map((row) => ({
      rank: row.rank,
      threadPath: row.threadPath,
      threadTitle: row.threadTitle,
      distance: row.distance,
      similarity: Math.max(-1, Math.min(1, 1 - row.distance)),
      blendedScore: row.blendedScore,
      retrievalNormalizedScore: row.retrievalNormalizedScore,
      rerankScore: row.rerankScore,
    }));

    return {
      queryId: item.query.id,
      expectedThreadPaths: item.query.expectedThreadPaths,
      relevanceMode: item.relevanceMode,
      firstRelevantRank: item.firstRelevantRank,
      hitAt10: item.firstRelevantRank !== null && item.firstRelevantRank <= 10,
      hitAt20: item.firstRelevantRank !== null && item.firstRelevantRank <= 20,
      relevantCountAt10: item.relevantCountAt10,
      top1ThreadPath: top1?.threadPath ?? null,
      top1ThreadTitle: top1?.threadTitle ?? null,
      top1Similarity: item.similarityTop1,
      topResultsPreview,
    };
  });

  return {
    profileKey: options.profileKey,
    topK: options.topK,
    negativeSimilarityThreshold: options.negativeSimilarityThreshold,
    metrics,
    queryOutcomes,
    latencyStages: {
      embedding: options.embeddingLatency,
      retrieval: computeLatencyStats(retrievalDurationsMs),
      rerank: computeLatencyStats(rerankDurationsMs),
      total: computeLatencyStats(totalDurationsMs),
    },
  };
};

const resolveRerankedProfileKeys = (options: {
  readonly profileKey: string;
  readonly multiProfileKeys: readonly string[];
}): readonly string[] | undefined => {
  if (options.profileKey === PROFILE_KEY_ALL) {
    return undefined;
  }

  if (options.profileKey === PROFILE_KEY_MULTI_PROFILE) {
    return options.multiProfileKeys;
  }

  return [options.profileKey];
};

const runVectorSearch = async (options: {
  readonly prisma: PrismaClient;
  readonly vectorLiteral: string;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly profileKey: string;
  readonly topK: number;
  readonly vectorSearchMode: VectorSearchMode;
  readonly hnswEfSearchOverride: number | undefined;
}): Promise<readonly SearchRow[]> => {
  if (options.dimensions <= 0) {
    throw new Error('Embedding dimensions must be greater than zero.');
  }

  const candidateLimit = Math.max(options.topK, options.topK * 10);
  const vectorSearchSettings = resolveVectorSearchSettings({
    mode: options.vectorSearchMode,
    requestedLimit: candidateLimit,
    hnswEfSearchOverride: options.hnswEfSearchOverride,
  });
  const effectiveCandidateLimit = vectorSearchSettings.effectiveLimit;
  const distanceExpression = `(ce.embedding::halfvec(${options.dimensions}) <=> ($1::text)::halfvec(${options.dimensions}))`;

  const baseSelect = `
    SELECT
      candidates.text_chunk_id::text AS "textChunkId",
      c.external_id::text AS "threadPath",
      c.title::text AS "threadTitle",
      tc.profile_key::text AS "profileKey",
      candidates.distance AS "distance"
    FROM candidates
    JOIN text_chunks tc
      ON tc.id = candidates.text_chunk_id
    JOIN record_versions rv
      ON rv.id = tc.record_version_id
    JOIN records r
      ON r.id = rv.record_id
    JOIN collections c
      ON c.id = r.collection_id
    WHERE r.record_type_key = 'messenger_thread_transcript'
      AND r.current_version_id = rv.id
      AND tc.chunk_type_key = 'message_window'
    ORDER BY candidates.distance
  `;

  const rawSql =
    options.profileKey === PROFILE_KEY_ALL
      ? `
          WITH candidates AS (
            SELECT
              ce.text_chunk_id AS text_chunk_id,
              (${distanceExpression})::double precision AS distance
            FROM chunk_embeddings ce
            WHERE ce.model_key = $2::text
              AND ce.dimensions = $3::int
              AND ce.chunk_type_key = 'message_window'
            ORDER BY ${distanceExpression}
            LIMIT $4::int
          )
          ${baseSelect}
          LIMIT $5::int
        `
      : `
          WITH candidates AS (
            SELECT
              ce.text_chunk_id AS text_chunk_id,
              (${distanceExpression})::double precision AS distance
            FROM chunk_embeddings ce
            WHERE ce.model_key = $2::text
              AND ce.dimensions = $3::int
              AND ce.chunk_type_key = 'message_window'
              AND ce.profile_key = $4::text
            ORDER BY ${distanceExpression}
            LIMIT $5::int
          )
          ${baseSelect}
          LIMIT $6::int
        `;

  const rows = await options.prisma.$transaction(
    async (tx) => {
      await vectorSearchSettings.sessionStatements.reduce<Promise<void>>(
        (promise, statement) =>
          promise.then(async () => {
            await tx.$executeRawUnsafe(statement);
          }),
        Promise.resolve(),
      );

      return options.profileKey === PROFILE_KEY_ALL
        ? tx.$queryRawUnsafe<readonly Omit<SearchRow, 'rank'>[]>(
            rawSql,
            options.vectorLiteral,
            options.modelKey,
            options.dimensions,
            effectiveCandidateLimit,
            options.topK,
          )
        : tx.$queryRawUnsafe<readonly Omit<SearchRow, 'rank'>[]>(
            rawSql,
            options.vectorLiteral,
            options.modelKey,
            options.dimensions,
            options.profileKey,
            effectiveCandidateLimit,
            options.topK,
          );
    },
    {
      timeout: VECTOR_SEARCH_TRANSACTION_TIMEOUT_MS,
      maxWait: VECTOR_SEARCH_TRANSACTION_MAX_WAIT_MS,
    },
  );

  return rows.map((row, index) => ({
    ...row,
    rank: index + 1,
  }));
};

const computeMetrics = (options: {
  readonly results: readonly {
    readonly query: EvalQuery;
    readonly rows: readonly SearchRow[];
    readonly similarityTop1: number | null;
    readonly relevanceMode: 'message' | 'thread';
    readonly firstRelevantRank: number | null;
    readonly relevantCountAt10: number;
    readonly relevantCountAt20: number;
    readonly ndcgAt10: number;
  }[];
  readonly topK: number;
  readonly negativeSimilarityThreshold: number;
}): MetricsRow => {
  const positives = options.results.filter(
    (item) => item.query.expectedThreadPaths.length > 0,
  );
  const negatives = options.results.filter(
    (item) => item.query.expectedThreadPaths.length === 0,
  );

  const positiveMetrics = positives.reduce(
    (accumulator, item) => {
      const hasHitAt10 = item.firstRelevantRank !== null && item.firstRelevantRank <= 10;
      const hasHitAt20 = item.firstRelevantRank !== null && item.firstRelevantRank <= 20;
      const precisionAt10 = item.relevantCountAt10 / 10;
      const mrrAt10 =
        item.firstRelevantRank === null || item.firstRelevantRank > 10
          ? 0
          : 1 / item.firstRelevantRank;
      const ndcgAt10 = item.ndcgAt10;

      return {
        hitAt10: accumulator.hitAt10 + (hasHitAt10 ? 1 : 0),
        hitAt20: accumulator.hitAt20 + (hasHitAt20 ? 1 : 0),
        precisionSumAt10: accumulator.precisionSumAt10 + precisionAt10,
        mrrSumAt10: accumulator.mrrSumAt10 + mrrAt10,
        ndcgSumAt10: accumulator.ndcgSumAt10 + ndcgAt10,
      };
    },
    {
      hitAt10: 0,
      hitAt20: 0,
      precisionSumAt10: 0,
      mrrSumAt10: 0,
      ndcgSumAt10: 0,
    },
  );

  const negativeTop1Similarities = negatives
    .map((item) => item.similarityTop1)
    .filter((value): value is number => value !== null);
  const negativeTop1FalsePositiveCount = negativeTop1Similarities.filter(
    (similarity) => similarity >= options.negativeSimilarityThreshold,
  ).length;

  const positiveCount = positives.length;
  const negativeCount = negatives.length;

  return {
    queryCount: options.results.length,
    positiveQueryCount: positiveCount,
    negativeQueryCount: negativeCount,
    recallAt10: positiveCount === 0 ? 0 : positiveMetrics.hitAt10 / positiveCount,
    recallAt20: positiveCount === 0 ? 0 : positiveMetrics.hitAt20 / positiveCount,
    precisionAt10:
      positiveCount === 0 ? 0 : positiveMetrics.precisionSumAt10 / positiveCount,
    mrrAt10: positiveCount === 0 ? 0 : positiveMetrics.mrrSumAt10 / positiveCount,
    ndcgAt10: positiveCount === 0 ? 0 : positiveMetrics.ndcgSumAt10 / positiveCount,
    negativeTop1FalsePositiveRate:
      negativeCount === 0
        ? 0
        : negativeTop1FalsePositiveCount / negativeCount,
    negativeTop1AverageSimilarity:
      negativeTop1Similarities.length === 0
        ? 0
        : negativeTop1Similarities.reduce((sum, value) => sum + value, 0) /
          negativeTop1Similarities.length,
  };
};

const computeNdcgAtK = (relevanceFlags: readonly boolean[]): number => {
  if (relevanceFlags.length === 0) {
    return 0;
  }

  const relevantCount = relevanceFlags.filter(Boolean).length;

  if (relevantCount === 0) {
    return 0;
  }

  const dcg = relevanceFlags.reduce<number>((sum, relevant, index) => {
    if (!relevant) {
      return sum;
    }

    const discount = 1 / Math.log2(index + 2);
    return sum + discount;
  }, 0);

  const idcg = Array.from({ length: relevantCount }).reduce<number>(
    (sum, _value, index) => {
      const discount = 1 / Math.log2(index + 2);
      return sum + discount;
    },
    0,
  );

  return idcg === 0 ? 0 : dcg / idcg;
};

const computeRelevanceStats = async (options: {
  readonly prisma: PrismaClient;
  readonly query: EvalQuery;
  readonly rows: readonly SearchRow[];
}): Promise<{
  readonly relevanceMode: 'message' | 'thread';
  readonly firstRelevantRank: number | null;
  readonly relevantCountAt10: number;
  readonly relevantCountAt20: number;
  readonly ndcgAt10: number;
}> => {
  if (options.query.expectedThreadPaths.length === 0) {
    return {
      relevanceMode: 'thread',
      firstRelevantRank: null,
      relevantCountAt10: 0,
      relevantCountAt20: 0,
      ndcgAt10: 0,
    };
  }

  const targets = collectTargetMessages(options.query);

  if (targets.length === 0) {
    const relevantRanks = options.rows
      .filter((row) => options.query.expectedThreadPaths.includes(row.threadPath))
      .map((row) => row.rank);
    const firstRelevantRank =
      relevantRanks.length === 0 ? null : Math.min(...relevantRanks);
    const relevantCountAt10 = options.rows
      .slice(0, 10)
      .filter((row) => options.query.expectedThreadPaths.includes(row.threadPath))
      .length;
    const relevantCountAt20 = options.rows
      .slice(0, 20)
      .filter((row) => options.query.expectedThreadPaths.includes(row.threadPath))
      .length;
    const ndcgAt10 = computeNdcgAtK(
      options.rows
        .slice(0, 10)
        .map((row) => options.query.expectedThreadPaths.includes(row.threadPath)),
    );

    return {
      relevanceMode: 'thread',
      firstRelevantRank,
      relevantCountAt10,
      relevantCountAt20,
      ndcgAt10,
    };
  }

  if (options.rows.length === 0) {
    return {
      relevanceMode: 'message',
      firstRelevantRank: null,
      relevantCountAt10: 0,
      relevantCountAt20: 0,
      ndcgAt10: 0,
    };
  }

  const relevantChunkIds = await findRelevantChunkIdsForMessageTargets({
    prisma: options.prisma,
    targets,
    chunkIds: options.rows.map((row) => row.textChunkId),
  });

  const relevantRanks = options.rows
    .filter((row) => relevantChunkIds.has(row.textChunkId))
    .map((row) => row.rank);
  const firstRelevantRank =
    relevantRanks.length === 0 ? null : Math.min(...relevantRanks);
  const relevantCountAt10 = options.rows
    .slice(0, 10)
    .filter((row) => relevantChunkIds.has(row.textChunkId))
    .length;
  const relevantCountAt20 = options.rows
    .slice(0, 20)
    .filter((row) => relevantChunkIds.has(row.textChunkId))
    .length;
  const ndcgAt10 = computeNdcgAtK(
    options.rows.slice(0, 10).map((row) => relevantChunkIds.has(row.textChunkId)),
  );

  return {
    relevanceMode: 'message',
    firstRelevantRank,
    relevantCountAt10,
    relevantCountAt20,
    ndcgAt10,
  };
};

const collectTargetMessages = (query: EvalQuery): readonly TargetMessagePointer[] => {
  const primary = query.targetMessage === undefined ? [] : [query.targetMessage];
  const alternates = query.targetMessageAlternates ?? [];

  return [...primary, ...alternates].filter(
    (item): item is TargetMessagePointer =>
      typeof item.sourceRecordVersionId === 'string' &&
      item.sourceRecordVersionId.trim().length > 0,
  );
};

const findRelevantChunkIdsForMessageTargets = async (options: {
  readonly prisma: PrismaClient;
  readonly targets: readonly TargetMessagePointer[];
  readonly chunkIds: readonly string[];
}): Promise<ReadonlySet<string>> => {
  const uniqueChunkIds = Array.from(new Set(options.chunkIds));

  if (uniqueChunkIds.length === 0) {
    return new Set();
  }

  const targetRecordVersionIds = Array.from(
    new Set(options.targets.map((item) => item.sourceRecordVersionId)),
  );
  const targetUnitKeys = Array.from(
    new Set(
      options.targets
        .map((item) => item.sourceMessageKey)
        .filter((value): value is string => value !== undefined),
    ),
  );

  const sources = await options.prisma.textChunkSource.findMany({
    where: {
      textChunkId: { in: uniqueChunkIds },
      OR: [
        {
          sourceRecordVersionId: { in: targetRecordVersionIds },
        },
        ...(targetUnitKeys.length === 0 ? [] : [{ sourceUnitKey: { in: targetUnitKeys } }]),
      ],
    },
    select: {
      textChunkId: true,
    },
  });

  return new Set(sources.map((source) => source.textChunkId));
};

const computeLatencyStats = (durationsMs: readonly number[]): LatencyStats => {
  if (durationsMs.length === 0) {
    return { count: 0, averageMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  }

  const ordered = durationsMs.slice().sort((a, b) => a - b);
  const p50Index = Math.min(
    ordered.length - 1,
    Math.max(0, Math.ceil(ordered.length * 0.5) - 1),
  );
  const p95Index = Math.min(
    ordered.length - 1,
    Math.max(0, Math.ceil(ordered.length * 0.95) - 1),
  );
  const averageMs =
    durationsMs.reduce((sum, value) => sum + value, 0) / durationsMs.length;

  return {
    count: durationsMs.length,
    averageMs,
    p50Ms: ordered[p50Index],
    p95Ms: ordered[p95Index],
    maxMs: ordered[ordered.length - 1],
  };
};

const toHalfvecLiteral = (vector: readonly number[]): string => {
  if (vector.length === 0) {
    throw new Error('Cannot build halfvec literal for empty vector.');
  }

  const hasInvalid = vector.some((value) => !Number.isFinite(value));

  if (hasInvalid) {
    throw new Error('Vector contains non-finite values (NaN/Infinity).');
  }

  return `[${vector.map((value) => String(value)).join(',')}]`;
};

const parseEvalQuery = (value: unknown, index: number): EvalQuery => {
  if (!isRecord(value)) {
    throw new Error(`Query at index ${index} must be an object.`);
  }

  const id = value.id;
  const text = value.text;
  const queryInstruction = value.queryInstruction;
  const expectedThreadPaths = value.expectedThreadPaths;
  const targetMessage = value.targetMessage;
  const targetMessageAlternates = value.targetMessageAlternates;

  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new Error(`Query at index ${index} must have non-empty string id.`);
  }

  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new Error(`Query "${id}" must have non-empty string text.`);
  }

  if (!Array.isArray(expectedThreadPaths) || expectedThreadPaths.some((item) => typeof item !== 'string')) {
    throw new Error(
      `Query "${id}" must have expectedThreadPaths: string[].`,
    );
  }

  if (
    queryInstruction !== undefined &&
    (typeof queryInstruction !== 'string' || queryInstruction.trim().length === 0)
  ) {
    throw new Error(
      `Query "${id}" queryInstruction must be a non-empty string when present.`,
    );
  }

  return {
    id,
    text,
    queryInstruction:
      typeof queryInstruction === 'string' ? queryInstruction : undefined,
    expectedThreadPaths,
    targetMessage: parseOptionalTargetMessage(targetMessage, `Query "${id}" targetMessage`),
    targetMessageAlternates: parseOptionalTargetMessageAlternates(
      targetMessageAlternates,
      `Query "${id}" targetMessageAlternates`,
    ),
  };
};

const parseOptionalTargetMessage = (
  value: unknown,
  label: string,
): TargetMessagePointer | undefined => {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (!isRecord(value)) {
    throw new Error(`${label} must be an object if present.`);
  }

  const sourceRecordVersionId = value.sourceRecordVersionId;
  const sourceMessageKey = value.sourceMessageKey;
  const occurredAtIso = value.occurredAtIso;
  const senderDisplayName = value.senderDisplayName;
  const matchPattern = value.matchPattern;

  if (typeof sourceRecordVersionId !== 'string' || sourceRecordVersionId.trim().length === 0) {
    throw new Error(`${label}.sourceRecordVersionId must be a non-empty string.`);
  }

  if (sourceMessageKey !== undefined && typeof sourceMessageKey !== 'string') {
    throw new Error(`${label}.sourceMessageKey must be a string if present.`);
  }

  if (occurredAtIso !== undefined && typeof occurredAtIso !== 'string') {
    throw new Error(`${label}.occurredAtIso must be a string if present.`);
  }

  if (senderDisplayName !== undefined && typeof senderDisplayName !== 'string') {
    throw new Error(`${label}.senderDisplayName must be a string if present.`);
  }

  if (matchPattern !== undefined && typeof matchPattern !== 'string') {
    throw new Error(`${label}.matchPattern must be a string if present.`);
  }

  return {
    sourceRecordVersionId,
    sourceMessageKey: typeof sourceMessageKey === 'string' ? sourceMessageKey : undefined,
    occurredAtIso: typeof occurredAtIso === 'string' ? occurredAtIso : undefined,
    senderDisplayName: typeof senderDisplayName === 'string' ? senderDisplayName : undefined,
    matchPattern: typeof matchPattern === 'string' ? matchPattern : undefined,
  };
};

const parseOptionalTargetMessageAlternates = (
  value: unknown,
  label: string,
): readonly TargetMessagePointer[] | undefined => {
  if (value === undefined || value === null) {
    return undefined;
  }

  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array if present.`);
  }

  return value
    .map((item, index) => parseOptionalTargetMessage(item, `${label}[${index}]`))
    .filter((item): item is TargetMessagePointer => item !== undefined);
};

const collectProfileKeys = (options: {
  readonly includeAllProfiles: boolean;
  readonly includeMultiProfileFusion: boolean;
}): readonly string[] => {
  const messengerLayers = createMessengerChunkLayers();
  const profileKeys = messengerLayers.flatMap((layer) =>
    layer.mode === 'windowed' ? layer.profiles.map((profile) => profile.profileKey) : [],
  );

  const withAll = options.includeAllProfiles
    ? [...profileKeys, PROFILE_KEY_ALL]
    : profileKeys;

  return options.includeMultiProfileFusion
    ? [...withAll, PROFILE_KEY_MULTI_PROFILE]
    : withAll;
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

const parseScoreNormalization = (value: string): 'none' | 'min_max' => {
  if (value === 'none' || value === 'min_max') {
    return value;
  }

  throw new Error(
    `Invalid rerank score normalization "${value}". Expected "none" or "min_max".`,
  );
};

const checkHasEmbeddings = async (
  prisma: PrismaClient,
  modelKey: string,
  dimensions: number,
): Promise<boolean> => {
  const rows = await prisma.$queryRawUnsafe<readonly { readonly present: number }[]>(
    `SELECT 1 AS present FROM chunk_embeddings WHERE model_key = $1::text AND dimensions = $2::int LIMIT 1`,
    modelKey,
    dimensions,
  );

  return rows.length > 0;
};

const printHelp = (): void => {
  process.stdout.write(`
Usage:
  pnpm ts:run src/scripts/eval-messenger-retrieval.ts [options]

Options:
  --rerank[=true|false]               Evaluate retrieval + reranking pipeline (default: false)
  --queries-file=<path>               Query JSON file (default: local/eval/messenger-retrieval-eval-queries.json if present, else src/scripts/messenger-retrieval-eval-queries.example.json)
  --query-instruction=<text>          Default query embedding instruction (default: Messenger personal-memory retrieval for instruction-tuned embedding models)
  --out=<path>                        Output report path (default: EXOMEM_OUTPUTS_DIR/output-<report>.json when EXOMEM_OUTPUTS_DIR is set (prefix configurable via EXOMEM_OUTPUT_FILE_PREFIX), else local/eval/<report>.json)
  --top-k=<number>                    Top-K results to retrieve per query (default: 20)
  --include-all-profiles[=true|false] Also run combined searches: '__all__' (ann-only), and '__multi_profile__' (reranked only) (default: false)
  --negative-sim-threshold=<number>   Similarity threshold for negative control false positives (default: 0.35)

Vector search options:
  --vector-search-mode=<hnsw|exact>   Vector search strategy (default: hnsw)
  --hnsw-ef-search=<number>           Override pgvector hnsw.ef_search (default: min(1000, candidateLimit*5))

Reranking options (requires --rerank):
  --rerank-backend-type=<deterministic|http> (default: ${DEFAULT_RERANK_BACKEND_TYPE})
  --rerank-model-key=<value>          (default: env RERANK_MODEL_NAME or ${DEFAULT_RERANK_MODEL_KEY})
  --rerank-endpoint=<value>           HTTP /v1/rerank URL (default: env RERANK_ENDPOINT or ${DEFAULT_RERANK_ENDPOINT})
  --rerank-batch-size=<number>        (default: ${DEFAULT_RERANK_BATCH_SIZE})
  --rerank-concurrency=<number>       (default: ${DEFAULT_RERANK_CONCURRENCY})
  --rerank-retry-attempts=<number>    (default: ${DEFAULT_RERANK_RETRY_ATTEMPTS})
  --rerank-retry-base-delay-ms=<number> (default: ${DEFAULT_RERANK_RETRY_BASE_DELAY_MS})
  --rerank-timeout-ms=<number>        HTTP timeout in ms (0 disables; default: ${DEFAULT_RERANK_TIMEOUT_MS})
  --rerank-score-normalization=<none|min_max> (default: min_max)
  --candidate-limit=<number>          Candidate pool size before reranking (default: 40)
  --per-profile-candidate-limit=<number> Per-profile candidate cap in '__multi_profile__' mode (default: 20)
  --rerank-limit=<number>             Number of candidates to rerank (default: candidate-limit)
  --rrf-k=<number>                    Reciprocal Rank Fusion k (default: 60)
  --min-rerank-weight=<number>        Minimum rerank weight at top ranks (default: 0.2)
  --max-rerank-weight=<number>        Maximum rerank weight by rerankLimit (default: 0.7)

Embedding options:
  --embedding-backend-type=<openai_compatible|deterministic>
  --embedding-model-key=<value>
  --embedding-dimensions=<number>
  --embedding-endpoint=<value>        OpenAI-compatible /v1/embeddings URL (default: env or http://127.0.0.1:8000/v1/embeddings)
  --embedding-batch-size=<number>     (default: 32)
  --embedding-concurrency=<number>    (default: 4)
  --embedding-retry-attempts=<number> (default: 3)
  --embedding-retry-base-delay-ms=<number> (default: 250)
  --embedding-normalize[=true|false]  (default: true)
  --embedding-document-prefix=<value>
  --embedding-query-prefix=<value>

Notes:
  - This script evaluates retrieval over Messenger transcript chunks only (record_type_key='messenger_thread_transcript').
  - It never prints chunk text to stdout; the report contains only ids, titles, and aggregate metrics.
  - Report default file name is ${DEFAULT_ANN_REPORT_FILE_BASE_NAME} for ann-only and ${DEFAULT_RERANK_REPORT_FILE_BASE_NAME} for reranked runs.
`);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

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

const resolveDefaultReportPath = (
  args: Map<string, string | boolean>,
  options: { readonly rerankEnabled: boolean },
): string => {
  const outFlag = readStringArg(args, 'out');

  if (outFlag !== undefined) {
    return outFlag;
  }

  const reportBaseName = options.rerankEnabled
    ? DEFAULT_RERANK_REPORT_FILE_BASE_NAME
    : DEFAULT_ANN_REPORT_FILE_BASE_NAME;
  const localReportPath = options.rerankEnabled
    ? DEFAULT_LOCAL_RERANK_REPORT_PATH
    : DEFAULT_LOCAL_ANN_REPORT_PATH;

  const outputsDir = process.env.EXOMEM_OUTPUTS_DIR;
  if (outputsDir !== undefined && outputsDir.trim().length > 0) {
    const prefix = resolveFilePrefix(process.env.EXOMEM_OUTPUT_FILE_PREFIX, 'output-');
    return resolve(outputsDir, `${prefix}${reportBaseName}`);
  }

  return localReportPath;
};

const sha256Text = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

const loadQueryFile = (
  path: string,
): { readonly file: EvalQueryFile; readonly rawJson: string; readonly sha256: string } => {
  const rawJson = readFileSync(path, 'utf8');
  const sha256 = sha256Text(rawJson);
  return {
    file: parseQueryFileJson(rawJson, path),
    rawJson,
    sha256,
  };
};

const parseQueryFileJson = (rawJson: string, pathForErrors: string): EvalQueryFile => {
  const parsed = JSON.parse(rawJson) as unknown;

  if (!isRecord(parsed)) {
    throw new Error(`Query file ${pathForErrors} must contain a JSON object root.`);
  }

  if (!Array.isArray(parsed.queries)) {
    throw new Error(`Query file ${pathForErrors} must contain a 'queries' array.`);
  }

  const queries = parsed.queries.map((query, index) => parseEvalQuery(query, index));

  return {
    version: typeof parsed.version === 'number' ? parsed.version : 1,
    generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : undefined,
    notes: typeof parsed.notes === 'string' ? parsed.notes : undefined,
    queries,
  };
};

const snapshotFileToExperimentInputsDir = (options: {
  readonly sourcePath: string;
  readonly content: string;
  readonly sha256: string;
}): string | null => {
  const inputsDirRaw = process.env.EXOMEM_INPUTS_DIR;
  const inputsDir = inputsDirRaw === undefined ? null : inputsDirRaw.trim();

  if (inputsDir === null || inputsDir.length === 0) {
    return null;
  }

  mkdirSync(inputsDir, { recursive: true });

  const prefix = resolveFilePrefix(process.env.EXOMEM_INPUT_FILE_PREFIX, 'input-');
  const baseName = basename(options.sourcePath);
  const preferredPath = resolve(inputsDir, `${prefix}${baseName}`);

  if (!existsSync(preferredPath)) {
    writeFileSync(preferredPath, options.content, 'utf8');
    return preferredPath;
  }

  const existingChecksum = sha256Text(readFileSync(preferredPath, 'utf8'));
  if (existingChecksum === options.sha256) {
    return preferredPath;
  }

  const parsed = parse(baseName);
  const resolvedPath = resolve(
    inputsDir,
    `${prefix}${parsed.name}.${options.sha256}${parsed.ext}`,
  );
  writeFileSync(resolvedPath, options.content, 'utf8');
  return resolvedPath;
};

const resolveFilePrefix = (raw: string | undefined, fallback: string): string => {
  const trimmed = raw === undefined ? '' : raw.trim();
  const chosen = trimmed.length === 0 ? fallback : trimmed;
  return chosen.endsWith('-') ? chosen : `${chosen}-`;
};

void main();
