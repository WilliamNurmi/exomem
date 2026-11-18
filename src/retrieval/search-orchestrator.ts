import { performance } from 'node:perf_hooks';

import { VectorizationService } from '../ingestion/vectorization/types';

import { reciprocalRankFusion } from './fusion';
import { CandidateRetriever } from './pgvector-candidate-retriever';
import { computeLinearBlendWeight, minMaxNormalize } from './scoring';
import { RerankScoreNormalization } from './reranking/config';
import { RerankingService } from './reranking/types';
import {
  SearchCandidate,
  SearchMode,
  SearchQueryEmbedding,
  SearchRequest,
  SearchResponse,
  SearchResult,
} from './types';

export interface RerankedSearchConfig {
  readonly candidateRetriever: CandidateRetriever;
  readonly vectorizationService: VectorizationService;
  readonly rerankingService?: RerankingService;
  readonly rerankScoreNormalization: RerankScoreNormalization;
  readonly reciprocalRankFusionK: number;
  readonly defaultPerProfileCandidateLimit: number;
  readonly defaultCandidateLimit: number;
  readonly defaultRerankLimit: number;
  readonly defaultResultLimit: number;
  readonly blend: {
    readonly minRerankWeight: number;
    readonly maxRerankWeight: number;
  };
}

export interface RerankedSearchService {
  readonly search: (request: SearchRequest) => Promise<SearchResponse>;
}

export const createRerankedSearchService = (
  config: RerankedSearchConfig,
): RerankedSearchService => {
  validateConfig(config);

  return {
    search: async (request): Promise<SearchResponse> => {
      validateSearchRequest(request);

      const startedAtMs = performance.now();
      const mode: SearchMode = request.mode ?? 'interactive';
      const perProfileCandidateLimit =
        request.limits?.perProfileCandidateLimit ?? config.defaultPerProfileCandidateLimit;
      const candidateLimit = request.limits?.candidateLimit ?? config.defaultCandidateLimit;
      const rerankLimit = request.limits?.rerankLimit ?? config.defaultRerankLimit;
      const resultLimit = request.limits?.resultLimit ?? config.defaultResultLimit;

      if (rerankLimit > candidateLimit) {
        throw new Error('rerankLimit must be <= candidateLimit.');
      }

      if (resultLimit > candidateLimit) {
        throw new Error('resultLimit must be <= candidateLimit.');
      }

      const embeddingOutcome = await resolveQueryEmbedding({
        override: request.queryEmbedding,
        vectorizationService: config.vectorizationService,
        queryText: request.queryText,
        queryInstruction: request.queryInstruction,
      });
      const queryEmbedding = embeddingOutcome.embedding;

      const candidateRetrievalStartedAtMs = performance.now();
      const candidates = await config.candidateRetriever.fetchCandidates({
        queryVector: queryEmbedding.vector,
        modelKey: queryEmbedding.modelKey,
        dimensions: queryEmbedding.dimensions,
        candidateLimit,
        perProfileCandidateLimit:
          request.filters?.profileKeys === undefined ? undefined : perProfileCandidateLimit,
        filters: request.filters,
      });
      const candidateRetrievalMs = performance.now() - candidateRetrievalStartedAtMs;

      if (candidates.length === 0) {
        const totalMs = performance.now() - startedAtMs;

        return {
          queryText: request.queryText,
          modelKey: queryEmbedding.modelKey,
          dimensions: queryEmbedding.dimensions,
          candidateCount: 0,
          rerankedCount: 0,
          timingsMs: {
            embeddingMs: embeddingOutcome.durationMs,
            candidateRetrievalMs,
            rerankingMs: 0,
            totalMs,
          },
          results: [],
        };
      }

      const fused = fuseCandidates(candidates, config.reciprocalRankFusionK);
      const considered = fused.slice(0, Math.min(fused.length, candidateLimit));
      const requestedRerankCount = Math.min(considered.length, rerankLimit);
      const rerankTargets =
        config.rerankingService === undefined
          ? []
          : considered.slice(0, requestedRerankCount);

      const retrievalScores = considered.map((item) => item.rrfScore);
      const normalizedRetrievalScores = minMaxNormalize(retrievalScores);

      const retrievalScored = considered.map((item, index) => ({
        ...item,
        retrievalRank: index + 1,
        retrievalNormalizedScore: normalizedRetrievalScores[index],
      }));

      const rerankingStartedAtMs = performance.now();
      const rerankOutcome = await fetchRerankScoreByChunkId({
        mode,
        rerankingService: config.rerankingService,
        queryText: request.queryText,
        normalization: config.rerankScoreNormalization,
        candidates: rerankTargets,
      });
      const rerankingMs = performance.now() - rerankingStartedAtMs;
      const rerankCount = rerankOutcome.rerankCount;
      const rerankScoreByChunkId = rerankOutcome.scoreByChunkId;

      const blended = retrievalScored.map((item) => {
        const rerank = rerankScoreByChunkId.get(item.candidate.textChunkId);
        const shouldBlend = rerank !== undefined;
        const blendWeight = shouldBlend
          ? computeLinearBlendWeight({
              rank: item.retrievalRank,
              total: rerankCount,
              minWeight: config.blend.minRerankWeight,
              maxWeight: config.blend.maxRerankWeight,
            })
          : 0;
        const rerankNormalized = shouldBlend ? rerank.normalized : null;
        const blendedScore = shouldBlend
          ? (1 - blendWeight) * item.retrievalNormalizedScore +
            blendWeight * rerank.normalized
          : item.retrievalNormalizedScore;

        return {
          ...item,
          rerankScore: shouldBlend ? rerank.raw : null,
          rerankNormalizedScore: rerankNormalized,
          blendWeight,
          blendedScore,
        };
      });

      const ordered = blended
        .slice()
        .sort((left, right) => {
          if (right.blendedScore !== left.blendedScore) {
            return right.blendedScore - left.blendedScore;
          }

          if (right.rrfScore !== left.rrfScore) {
            return right.rrfScore - left.rrfScore;
          }

          if (left.candidate.retrieval.distance !== right.candidate.retrieval.distance) {
            return left.candidate.retrieval.distance - right.candidate.retrieval.distance;
          }

          return left.candidate.textChunkId.localeCompare(right.candidate.textChunkId);
        })
        .slice(0, resultLimit);

      const results = ordered.map((item, index): SearchResult => ({
        rank: index + 1,
        candidate: item.candidate,
        scores: {
          retrievalRrfScore: item.rrfScore,
          retrievalNormalizedScore: item.retrievalNormalizedScore,
          rerankScore: item.rerankScore,
          rerankNormalizedScore: item.rerankNormalizedScore,
          blendWeight: item.blendWeight,
          blendedScore: item.blendedScore,
        },
      }));

      const totalMs = performance.now() - startedAtMs;

      return {
        queryText: request.queryText,
        modelKey: queryEmbedding.modelKey,
        dimensions: queryEmbedding.dimensions,
        candidateCount: considered.length,
        rerankedCount: rerankCount,
        timingsMs: {
          embeddingMs: embeddingOutcome.durationMs,
          candidateRetrievalMs,
          rerankingMs,
          totalMs,
        },
        results,
      };
    },
  };
};

interface FusedCandidate {
  readonly candidate: SearchCandidate;
  readonly rrfScore: number;
  readonly bestRank: number;
}

const fuseCandidates = (
  candidates: readonly SearchCandidate[],
  rrfK: number,
): readonly FusedCandidate[] => {
  const grouped = candidates.reduce<Map<string, readonly SearchCandidate[]>>(
    (accumulator, candidate) => {
      const key = candidate.profileKey;
      const existing = accumulator.get(key) ?? [];

      accumulator.set(key, [...existing, candidate]);

      return accumulator;
    },
    new Map(),
  );

  const sortedGroups = Array.from(grouped.values()).map((group) =>
    group
      .slice()
      .sort(
        (left, right) =>
          left.retrieval.distance - right.retrieval.distance ||
          left.textChunkId.localeCompare(right.textChunkId),
      ),
  );

  return reciprocalRankFusion({ groups: sortedGroups, k: rrfK }).map((row) => ({
    candidate: row.candidate,
    rrfScore: row.rrfScore,
    bestRank: row.bestRank,
  }));
};

const fetchRerankScoreByChunkId = async (options: {
  readonly mode: SearchMode;
  readonly rerankingService: RerankingService | undefined;
  readonly queryText: string;
  readonly candidates: readonly FusedCandidate[];
  readonly normalization: RerankScoreNormalization;
}): Promise<{
  readonly rerankCount: number;
  readonly scoreByChunkId: ReadonlyMap<string, { readonly raw: number; readonly normalized: number }>;
}> => {
  if (options.rerankingService === undefined || options.candidates.length === 0) {
    return { rerankCount: 0, scoreByChunkId: new Map() };
  }

  try {
    const rows = await options.rerankingService.rerank({
      queryText: options.queryText,
      documents: options.candidates.map((candidate) => candidate.candidate.chunkText),
    });

    const scoreByDocumentIndex = rows.reduce<Map<number, number>>((accumulator, row) => {
      if (!Number.isInteger(row.documentIndex)) {
        throw new Error(`Reranker returned non-integer documentIndex "${String(row.documentIndex)}".`);
      }

      if (row.documentIndex < 0 || row.documentIndex >= options.candidates.length) {
        throw new Error(
          `Reranker returned out-of-range documentIndex "${row.documentIndex}" for ${options.candidates.length} candidates.`,
        );
      }

      if (!Number.isFinite(row.score)) {
        throw new Error('Reranker returned non-finite score.');
      }

      if (accumulator.has(row.documentIndex)) {
        throw new Error(`Reranker returned duplicate documentIndex "${row.documentIndex}".`);
      }

      accumulator.set(row.documentIndex, row.score);
      return accumulator;
    }, new Map());

    if (scoreByDocumentIndex.size !== options.candidates.length) {
      throw new Error(
        `Reranker returned ${scoreByDocumentIndex.size} scores for ${options.candidates.length} candidates.`,
      );
    }

    const orderedRawScores = Array.from({ length: options.candidates.length }, (_, index) => {
      const score = scoreByDocumentIndex.get(index);

      if (score === undefined) {
        throw new Error(`Reranker missing score for documentIndex "${index}".`);
      }

      return score;
    });

    const orderedNormalizedScores =
      options.normalization === 'none'
        ? orderedRawScores
        : minMaxNormalize(orderedRawScores);

    const scoreByChunkId = options.candidates.reduce<
      Map<string, { readonly raw: number; readonly normalized: number }>
    >((accumulator, candidate, index) => {
      accumulator.set(candidate.candidate.textChunkId, {
        raw: orderedRawScores[index],
        normalized: orderedNormalizedScores[index],
      });

      return accumulator;
    }, new Map());

    return {
      rerankCount: options.candidates.length,
      scoreByChunkId,
    };
  } catch (error) {
    if (options.mode === 'interactive') {
      return { rerankCount: 0, scoreByChunkId: new Map() };
    }

    throw error;
  }
};

const validateConfig = (config: RerankedSearchConfig): void => {
  if (!Number.isFinite(config.reciprocalRankFusionK) || config.reciprocalRankFusionK <= 0) {
    throw new Error('reciprocalRankFusionK must be a finite number greater than zero.');
  }

  if (!Number.isInteger(config.defaultCandidateLimit) || config.defaultCandidateLimit <= 0) {
    throw new Error('defaultCandidateLimit must be a positive integer.');
  }

  if (
    !Number.isInteger(config.defaultPerProfileCandidateLimit) ||
    config.defaultPerProfileCandidateLimit <= 0
  ) {
    throw new Error('defaultPerProfileCandidateLimit must be a positive integer.');
  }

  if (!Number.isInteger(config.defaultRerankLimit) || config.defaultRerankLimit <= 0) {
    throw new Error('defaultRerankLimit must be a positive integer.');
  }

  if (!Number.isInteger(config.defaultResultLimit) || config.defaultResultLimit <= 0) {
    throw new Error('defaultResultLimit must be a positive integer.');
  }

  if (config.defaultRerankLimit > config.defaultCandidateLimit) {
    throw new Error('defaultRerankLimit must be <= defaultCandidateLimit.');
  }

  if (config.defaultResultLimit > config.defaultCandidateLimit) {
    throw new Error('defaultResultLimit must be <= defaultCandidateLimit.');
  }

  const minWeight = config.blend.minRerankWeight;
  const maxWeight = config.blend.maxRerankWeight;

  if (!Number.isFinite(minWeight) || !Number.isFinite(maxWeight)) {
    throw new Error('Blend weights must be finite.');
  }

  if (minWeight < 0 || minWeight > 1) {
    throw new Error('blend.minRerankWeight must be between 0 and 1.');
  }

  if (maxWeight < 0 || maxWeight > 1) {
    throw new Error('blend.maxRerankWeight must be between 0 and 1.');
  }

  if (minWeight > maxWeight) {
    throw new Error('blend.minRerankWeight must be <= blend.maxRerankWeight.');
  }
};

const validateSearchRequest = (request: SearchRequest): void => {
  if (request.queryText.trim().length === 0) {
    throw new Error('queryText must not be empty.');
  }

  if (
    request.queryInstruction !== undefined &&
    request.queryInstruction.trim().length === 0
  ) {
    throw new Error('queryInstruction must be non-empty when provided.');
  }

  const validatePositiveInt = (value: number | undefined, name: string): void => {
    if (value === undefined) {
      return;
    }

    if (!Number.isInteger(value) || value <= 0) {
      throw new Error(`${name} must be a positive integer.`);
    }
  };

  const embedding = request.queryEmbedding;
  if (embedding !== undefined) {
    validateQueryEmbedding(embedding);
  }

  validatePositiveInt(request.limits?.candidateLimit, 'candidateLimit');
  validatePositiveInt(request.limits?.perProfileCandidateLimit, 'perProfileCandidateLimit');
  validatePositiveInt(request.limits?.rerankLimit, 'rerankLimit');
  validatePositiveInt(request.limits?.resultLimit, 'resultLimit');
};

const validateQueryEmbedding = (embedding: SearchQueryEmbedding): void => {
  if (embedding.modelKey.trim().length === 0) {
    throw new Error('queryEmbedding.modelKey must not be empty.');
  }

  if (!Number.isInteger(embedding.dimensions) || embedding.dimensions <= 0) {
    throw new Error('queryEmbedding.dimensions must be a positive integer.');
  }

  if (embedding.vector.length !== embedding.dimensions) {
    throw new Error(
      `queryEmbedding.vector length mismatch. Expected ${embedding.dimensions}, got ${embedding.vector.length}.`,
    );
  }

  const hasInvalid = embedding.vector.some((value) => !Number.isFinite(value));

  if (hasInvalid) {
    throw new Error('queryEmbedding.vector contains non-finite values (NaN/Infinity).');
  }
};

const resolveQueryEmbedding = async (options: {
  readonly override: SearchQueryEmbedding | undefined;
  readonly vectorizationService: VectorizationService;
  readonly queryText: string;
  readonly queryInstruction: string | undefined;
}): Promise<{ readonly embedding: SearchQueryEmbedding; readonly durationMs: number }> => {
  if (options.override !== undefined) {
    return {
      embedding: options.override,
      durationMs: 0,
    };
  }

  const startedAtMs = performance.now();
  const embeddingResult = await options.vectorizationService.vectorize({
    inputKind: 'query',
    texts: [options.queryText],
    queryInstruction: options.queryInstruction,
  });
  const durationMs = performance.now() - startedAtMs;

  return {
    embedding: {
      vector: embeddingResult.vectors[0],
      modelKey: embeddingResult.modelKey,
      dimensions: embeddingResult.dimensions,
    },
    durationMs,
  };
};
