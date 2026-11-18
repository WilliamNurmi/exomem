import { splitIntoBatches } from '../shared/batching';

import {
  EmbeddingProvider,
  VectorizationRequest,
  VectorizationResult,
  VectorizationRuntimeConfig,
  VectorizationService,
} from './types';

interface IndexedInput {
  readonly index: number;
  readonly text: string;
}

interface IndexedVector {
  readonly index: number;
  readonly vector: readonly number[];
}

export const createVectorizationService = (
  provider: EmbeddingProvider,
  config: VectorizationRuntimeConfig,
): VectorizationService => {
  validateRuntimeConfig(config);

  return {
    provider,
    config,
    vectorize: async (request: VectorizationRequest): Promise<VectorizationResult> => {
      if (request.texts.length === 0) {
        return {
          vectors: [],
          modelKey: provider.modelKey,
          dimensions: provider.dimensions,
          providerKey: provider.providerKey,
          backendType: provider.backendType,
        };
      }

      validateRequest(request);
      const indexedInputs = request.texts.map((text, index) => ({
        index,
        text: formatInputText(provider, request, text),
      }));
      const batches = splitIntoBatches(indexedInputs, config.batchSize);
      const batchGroups = splitIntoBatches(
        batches,
        Math.max(1, config.concurrency),
      );
      const mutatingOrderedVectors: Array<readonly number[] | undefined> =
        Array.from({ length: request.texts.length });
      let completedCount = 0;
      await batchGroups.reduce<Promise<void>>(async (promise, group) => {
        await promise;

        const groupedResults = await Promise.all(
          group.map((batch) => embedBatchWithFallback(batch, provider, config)),
        );

        groupedResults.flat().forEach((row) => {
          mutatingOrderedVectors[row.index] = row.vector;
        });

        completedCount += group.reduce((sum, batch) => sum + batch.length, 0);
        request.onProgress?.(completedCount, request.texts.length);
      }, Promise.resolve());

      const orderedVectors = mutatingOrderedVectors.map((vector, index) => {
        if (vector === undefined) {
          throw new Error(`Vectorization result missing index=${index}.`);
        }

        return vector;
      });

      return {
        vectors: orderedVectors,
        modelKey: provider.modelKey,
        dimensions: provider.dimensions,
        providerKey: provider.providerKey,
        backendType: provider.backendType,
      };
    },
  };
};

const validateRequest = (request: VectorizationRequest): void => {
  if (
    request.inputKind === 'document' &&
    request.queryInstruction !== undefined &&
    request.queryInstruction.trim().length > 0
  ) {
    throw new Error('queryInstruction is only supported for query embeddings.');
  }
};

const embedBatchWithFallback = async (
  batch: readonly IndexedInput[],
  provider: EmbeddingProvider,
  config: VectorizationRuntimeConfig,
): Promise<readonly IndexedVector[]> => {
  try {
    return await embedBatch(batch, provider, config);
  } catch (error) {
    if (batch.length <= 1) {
      throw error;
    }

    return Promise.all(
      batch.map(async (item) => {
        const vectors = await embedBatch([item], provider, config);

        return vectors[0];
      }),
    );
  }
};

const embedBatch = async (
  batch: readonly IndexedInput[],
  provider: EmbeddingProvider,
  config: VectorizationRuntimeConfig,
): Promise<readonly IndexedVector[]> => {
  const vectors = await runWithRetry(
    () => provider.embedBatch(batch.map((item) => item.text)),
    config.retryPolicy.maxAttempts,
    config.retryPolicy.baseDelayMs,
  );

  if (vectors.length !== batch.length) {
    throw new Error(
      `Embedding provider returned ${vectors.length} vectors for ${batch.length} inputs.`,
    );
  }

  return vectors.map((vector, index) => ({
    index: batch[index].index,
    vector: validateAndMaybeNormalizeVector(vector, provider, config),
  }));
};

const validateAndMaybeNormalizeVector = (
  vector: readonly number[],
  provider: EmbeddingProvider,
  config: VectorizationRuntimeConfig,
): readonly number[] => {
  if (vector.length !== provider.dimensions) {
    throw new Error(
      `Embedding vector dimension mismatch for model "${provider.modelKey}". Expected ${provider.dimensions}, got ${vector.length}.`,
    );
  }

  if (config.normalizeVectors && !provider.capabilities.l2Normalized) {
    return normalizeVector(vector);
  }

  return vector;
};

const normalizeVector = (vector: readonly number[]): readonly number[] => {
  const sumSquares = vector.reduce<number>(
    (sum, value) => sum + value * value,
    0,
  );

  if (sumSquares === 0) {
    return vector;
  }

  const norm = Math.sqrt(sumSquares);

  return vector.map((value) => value / norm);
};

const runWithRetry = async <T>(
  execute: () => Promise<T>,
  maxAttempts: number,
  baseDelayMs: number,
): Promise<T> => {
  try {
    return await execute();
  } catch (error) {
    if (maxAttempts <= 1) {
      throw error;
    }

    await sleep(baseDelayMs);

    return runWithRetry(execute, maxAttempts - 1, baseDelayMs);
  }
};

const sleep = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const formatInputText = (
  provider: EmbeddingProvider,
  request: VectorizationRequest,
  text: string,
): string =>
  request.inputKind === 'query'
    ? provider.formatter.formatQuery(text, {
        queryInstruction: request.queryInstruction,
      })
    : provider.formatter.formatDocument(text);

const validateRuntimeConfig = (config: VectorizationRuntimeConfig): void => {
  if (config.batchSize <= 0) {
    throw new Error('Vectorization batch size must be greater than zero.');
  }

  if (config.concurrency <= 0) {
    throw new Error('Vectorization concurrency must be greater than zero.');
  }

  if (config.retryPolicy.maxAttempts <= 0) {
    throw new Error(
      'Vectorization retry maxAttempts must be greater than zero.',
    );
  }

  if (config.retryPolicy.baseDelayMs < 0) {
    throw new Error(
      'Vectorization retry baseDelayMs must be zero or positive.',
    );
  }
};
