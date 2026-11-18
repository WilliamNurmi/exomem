import { splitIntoBatches } from '../../ingestion/shared/batching';

import {
  RerankingProvider,
  RerankingRequest,
  RerankingResultRow,
  RerankingRuntimeConfig,
  RerankingService,
} from './types';

interface IndexedDocument {
  readonly index: number;
  readonly text: string;
}

interface IndexedScore {
  readonly documentIndex: number;
  readonly score: number;
}

export const createRerankingService = (
  provider: RerankingProvider,
  config: RerankingRuntimeConfig,
): RerankingService => {
  validateRuntimeConfig(config);

  return {
    provider,
    config,
    rerank: async (request: RerankingRequest): Promise<readonly RerankingResultRow[]> => {
      if (request.documents.length === 0) {
        return [];
      }

      const formattedQuery = provider.formatter.formatQuery(request.queryText);
      const indexedDocuments = request.documents.map((text, index) => ({
        index,
        text: provider.formatter.formatDocument(text),
      }));
      const batches = splitIntoBatches(indexedDocuments, config.batchSize);
      const batchGroups = splitIntoBatches(batches, Math.max(1, config.concurrency));

      const indexedScores = await batchGroups.reduce<Promise<readonly IndexedScore[]>>(
        async (promise, group) => {
          const accumulated = await promise;
          const groupResults = await Promise.all(
            group.map((batch) =>
              rerankBatchWithFallback(batch, formattedQuery, provider, config),
            ),
          );

          return [...accumulated, ...groupResults.flat()];
        },
        Promise.resolve([]),
      );

      const ordered = indexedScores
        .slice()
        .sort((left, right) => left.documentIndex - right.documentIndex);

      if (ordered.length !== request.documents.length) {
        throw new Error(
          `Reranking result size mismatch. Expected ${request.documents.length}, got ${ordered.length}.`,
        );
      }

      const indexMismatch = ordered.some((row, index) => row.documentIndex !== index);

      if (indexMismatch) {
        throw new Error('Reranking result indices did not cover all input documents.');
      }

      return ordered;
    },
  };
};

const rerankBatchWithFallback = async (
  batch: readonly IndexedDocument[],
  queryText: string,
  provider: RerankingProvider,
  config: RerankingRuntimeConfig,
): Promise<readonly IndexedScore[]> => {
  try {
    return await rerankBatch(batch, queryText, provider, config);
  } catch (error) {
    if (batch.length <= 1) {
      throw error;
    }

    return batch.reduce<Promise<readonly IndexedScore[]>>(async (promise, item) => {
      const accumulated = await promise;
      const scores = await rerankBatch([item], queryText, provider, config);

      return [...accumulated, scores[0]];
    }, Promise.resolve([]));
  }
};

const rerankBatch = async (
  batch: readonly IndexedDocument[],
  queryText: string,
  provider: RerankingProvider,
  config: RerankingRuntimeConfig,
): Promise<readonly IndexedScore[]> => {
  const rawScores = await runWithRetry(
    () => provider.rerankBatch(queryText, batch.map((item) => item.text)),
    config.retryPolicy.maxAttempts,
    config.retryPolicy.baseDelayMs,
  );

  if (rawScores.length !== batch.length) {
    throw new Error(
      `Reranking provider returned ${rawScores.length} scores for ${batch.length} documents.`,
    );
  }

  const ordered = rawScores
    .slice()
    .sort((left, right) => left.documentIndex - right.documentIndex);

  const indexMismatch = ordered.some((row, index) => row.documentIndex !== index);

  if (indexMismatch) {
    throw new Error('Reranking provider returned invalid document indices.');
  }

  return ordered.map((row) => ({
    documentIndex: batch[row.documentIndex].index,
    score: row.score,
  }));
};

const runWithRetry = async <T>(
  execute: () => Promise<T>,
  maxAttempts: number,
  baseDelayMs: number,
): Promise<T> => {
  type RetryOutcome =
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: unknown };

  const attemptNumbers = Array.from({ length: maxAttempts }, (_, index) => index + 1);

  const outcome = await attemptNumbers.reduce<Promise<RetryOutcome>>(
    async (promise, attemptNumber) => {
      const previous = await promise;

      if (previous.ok) {
        return previous;
      }

      if (attemptNumber > 1) {
        const delayMs = computeRetryDelayMs(baseDelayMs, attemptNumber);

        if (delayMs > 0) {
          await sleep(delayMs);
        }
      }

      try {
        const value = await execute();
        return { ok: true, value };
      } catch (error) {
        return { ok: false, error };
      }
    },
    Promise.resolve({ ok: false, error: new Error('Retry loop did not execute.') }),
  );

  if (outcome.ok) {
    return outcome.value;
  }

  throw outcome.error;
};

const sleep = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const computeRetryDelayMs = (baseDelayMs: number, attemptNumber: number): number => {
  if (baseDelayMs <= 0 || attemptNumber <= 1) {
    return 0;
  }

  const exponent = Math.min(6, attemptNumber - 2);
  const delayMs = baseDelayMs * Math.pow(2, exponent);

  return Math.round(Math.min(delayMs, 30_000));
};

const validateRuntimeConfig = (config: RerankingRuntimeConfig): void => {
  if (!Number.isInteger(config.batchSize) || config.batchSize <= 0) {
    throw new Error('Reranking batchSize must be a positive integer.');
  }

  if (!Number.isInteger(config.concurrency) || config.concurrency <= 0) {
    throw new Error('Reranking concurrency must be a positive integer.');
  }

  if (!Number.isInteger(config.retryPolicy.maxAttempts) || config.retryPolicy.maxAttempts <= 0) {
    throw new Error('Reranking retryPolicy.maxAttempts must be a positive integer.');
  }

  if (!Number.isInteger(config.retryPolicy.baseDelayMs) || config.retryPolicy.baseDelayMs < 0) {
    throw new Error('Reranking retryPolicy.baseDelayMs must be zero or positive.');
  }
};
