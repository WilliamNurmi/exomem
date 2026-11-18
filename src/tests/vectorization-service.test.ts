import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  createDeterministicEmbeddingProvider,
} from '../ingestion/vectorization/deterministic-embedding-provider';
import {
  createEmbeddingTextFormatter,
  createVectorizationFromConfig,
  DEFAULT_RETRIEVAL_QUERY_INSTRUCTION,
  HARRIER_OSS_06B_MODEL_KEY,
} from '../ingestion/vectorization';
import { createVectorizationService } from '../ingestion/vectorization/service';
import { EmbeddingProvider } from '../ingestion/vectorization/types';

void test('embedding formatter applies query instructions in Harrier format', () => {
  const formatter = createEmbeddingTextFormatter({
    queryInstruction: DEFAULT_RETRIEVAL_QUERY_INSTRUCTION,
  });

  assert.equal(
    formatter.formatQuery('coffee in Helsinki'),
    `Instruct: ${DEFAULT_RETRIEVAL_QUERY_INSTRUCTION}\nQuery: coffee in Helsinki`,
  );
  assert.equal(
    formatter.formatQuery('coffee in Helsinki', {
      queryInstruction: 'Retrieve cafe recommendations from personal notes',
    }),
    'Instruct: Retrieve cafe recommendations from personal notes\nQuery: coffee in Helsinki',
  );
});

void test('vectorization config gives Harrier a default query instruction', () => {
  const vectorization = createVectorizationFromConfig({
    backendType: 'openai_compatible',
    modelKey: HARRIER_OSS_06B_MODEL_KEY,
    dimensions: 1024,
    endpoint: 'http://127.0.0.1:8000/v1/embeddings',
    normalizeVectors: true,
    batchSize: 1,
    concurrency: 1,
    retryMaxAttempts: 1,
    retryBaseDelayMs: 0,
  });

  assert.equal(
    vectorization.provider.formatter.formatQuery('find travel plans'),
    `Instruct: ${DEFAULT_RETRIEVAL_QUERY_INSTRUCTION}\nQuery: find travel plans`,
  );
});

void test('vectorization config treats empty query instruction settings as unset', () => {
  const vectorization = createVectorizationFromConfig({
    backendType: 'openai_compatible',
    modelKey: HARRIER_OSS_06B_MODEL_KEY,
    dimensions: 1024,
    endpoint: 'http://127.0.0.1:8000/v1/embeddings',
    queryPrefix: '',
    queryInstruction: '',
    normalizeVectors: true,
    batchSize: 1,
    concurrency: 1,
    retryMaxAttempts: 1,
    retryBaseDelayMs: 0,
  });

  assert.equal(
    vectorization.provider.formatter.formatQuery('find travel plans'),
    `Instruct: ${DEFAULT_RETRIEVAL_QUERY_INSTRUCTION}\nQuery: find travel plans`,
  );
});

void test('vectorization service forwards per-request query instructions', async () => {
  const captured = {
    inputs: [] as readonly string[],
  };
  const provider: EmbeddingProvider = {
    providerKey: 'instruction_provider',
    backendType: 'test',
    modelKey: 'instruction-model',
    dimensions: 2,
    capabilities: {
      supportsBatching: true,
      supportsQueryEmbedding: true,
      expectedDimensions: 2,
      l2Normalized: true,
    },
    formatter: createEmbeddingTextFormatter({}),
    embedBatch: (inputs): Promise<readonly (readonly number[])[]> => {
      captured.inputs = inputs;

      return Promise.resolve(inputs.map(() => [1, 0]));
    },
  };
  const service = createVectorizationService(provider, {
    batchSize: 8,
    concurrency: 1,
    normalizeVectors: false,
    retryPolicy: {
      maxAttempts: 1,
      baseDelayMs: 0,
    },
  });

  await service.vectorize({
    inputKind: 'query',
    texts: ['hello'],
    queryInstruction: 'Retrieve personal memories',
  });

  assert.deepEqual(captured.inputs, [
    'Instruct: Retrieve personal memories\nQuery: hello',
  ]);
});

void test('deterministic embedding provider yields stable normalized vectors', async () => {
  const provider = createDeterministicEmbeddingProvider({
    modelKey: 'deterministic_hash_v1',
    dimensions: 12,
  });

  const [firstVector, secondVector] = await provider.embedBatch([
    'same input',
    'same input',
  ]);

  assert.deepEqual(firstVector, secondVector);
  const norm = Math.sqrt(
    firstVector.reduce((sum, value) => sum + value * value, 0),
  );
  assert.ok(Math.abs(norm - 1) < 1e-6);
});

void test('vectorization service rejects vectors with dimension mismatch', async () => {
  const provider: EmbeddingProvider = {
    providerKey: 'bad_provider',
    backendType: 'test',
    modelKey: 'bad-model',
    dimensions: 4,
    capabilities: {
      supportsBatching: true,
      supportsQueryEmbedding: true,
      expectedDimensions: 4,
      l2Normalized: false,
    },
    formatter: {
      formatDocument: (text: string): string => text,
      formatQuery: (text: string): string => text,
    },
    embedBatch: (): Promise<readonly (readonly number[])[]> =>
      Promise.resolve([[1, 2, 3]]),
  };

  const service = createVectorizationService(provider, {
    batchSize: 10,
    concurrency: 1,
    normalizeVectors: false,
    retryPolicy: {
      maxAttempts: 1,
      baseDelayMs: 0,
    },
  });

  await assert.rejects(
    () =>
      service.vectorize({
        inputKind: 'document',
        texts: ['hello'],
      }),
    /dimension mismatch/u,
  );
});

void test('vectorization service retries transient provider failures', async () => {
  let mutatingCallCount = 0;

  const provider: EmbeddingProvider = {
    providerKey: 'flaky_provider',
    backendType: 'test',
    modelKey: 'retry-model',
    dimensions: 2,
    capabilities: {
      supportsBatching: true,
      supportsQueryEmbedding: true,
      expectedDimensions: 2,
      l2Normalized: false,
    },
    formatter: {
      formatDocument: (text: string): string => text,
      formatQuery: (text: string): string => text,
    },
    embedBatch: (inputs): Promise<readonly (readonly number[])[]> => {
      mutatingCallCount += 1;

      if (mutatingCallCount === 1) {
        return Promise.reject(new Error('temporary outage'));
      }

      return Promise.resolve(inputs.map(() => [1, 0]));
    },
  };

  const service = createVectorizationService(provider, {
    batchSize: 8,
    concurrency: 1,
    normalizeVectors: false,
    retryPolicy: {
      maxAttempts: 2,
      baseDelayMs: 0,
    },
  });

  const result = await service.vectorize({
    inputKind: 'document',
    texts: ['one', 'two'],
  });

  assert.equal(mutatingCallCount, 2);
  assert.equal(result.vectors.length, 2);
});

void test('vectorization service falls back to per-item embedding when batch fails', async () => {
  let mutatingCallCount = 0;

  const provider: EmbeddingProvider = {
    providerKey: 'batch_fallback_provider',
    backendType: 'test',
    modelKey: 'fallback-model',
    dimensions: 2,
    capabilities: {
      supportsBatching: true,
      supportsQueryEmbedding: true,
      expectedDimensions: 2,
      l2Normalized: false,
    },
    formatter: {
      formatDocument: (text: string): string => text,
      formatQuery: (text: string): string => text,
    },
    embedBatch: (inputs): Promise<readonly (readonly number[])[]> => {
      mutatingCallCount += 1;

      if (inputs.length > 1) {
        return Promise.reject(new Error('batch not supported'));
      }

      return Promise.resolve([[0.5, 0.5]]);
    },
  };

  const service = createVectorizationService(provider, {
    batchSize: 3,
    concurrency: 1,
    normalizeVectors: false,
    retryPolicy: {
      maxAttempts: 1,
      baseDelayMs: 0,
    },
  });

  const result = await service.vectorize({
    inputKind: 'document',
    texts: ['one', 'two', 'three'],
  });

  assert.equal(mutatingCallCount, 4);
  assert.equal(result.vectors.length, 3);
});

void test('vectorization service throws after exhausting retries', async () => {
  let mutatingCallCount = 0;

  const provider: EmbeddingProvider = {
    providerKey: 'failing_provider',
    backendType: 'test',
    modelKey: 'failing-model',
    dimensions: 2,
    capabilities: {
      supportsBatching: true,
      supportsQueryEmbedding: true,
      expectedDimensions: 2,
      l2Normalized: false,
    },
    formatter: {
      formatDocument: (text: string): string => text,
      formatQuery: (text: string): string => text,
    },
    embedBatch: (): Promise<readonly (readonly number[])[]> => {
      mutatingCallCount += 1;

      return Promise.reject(new Error('permanent failure'));
    },
  };

  const service = createVectorizationService(provider, {
    batchSize: 4,
    concurrency: 1,
    normalizeVectors: false,
    retryPolicy: {
      maxAttempts: 3,
      baseDelayMs: 0,
    },
  });

  await assert.rejects(
    () =>
      service.vectorize({
        inputKind: 'document',
        texts: ['one'],
      }),
    /permanent failure/u,
  );
  assert.equal(mutatingCallCount, 3);
});
