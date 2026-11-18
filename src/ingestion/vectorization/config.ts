import { createEmbeddingTextFormatter } from './formatters';
import {
  normalizeQueryInstruction,
  resolveDefaultQueryInstructionForModel,
} from './query-instructions';
import {
  createDeterministicEmbeddingProvider,
} from './deterministic-embedding-provider';
import {
  createOpenAiCompatibleEmbeddingProvider,
  EmbeddingNetworkFailureMode,
} from './openai-compatible-embedding-provider';
import { createVectorizationService } from './service';
import {
  EmbeddingProvider,
  VectorizationRuntimeConfig,
  VectorizationService,
} from './types';

export const VECTORIZATION_VERSION = 'embedding_pipeline_v1';

export const DEFAULT_EMBEDDING_POLICY = {
  normalizeVectors: true,
  retryMaxAttempts: 3,
  retryBaseDelayMs: 250,
} as const;

export type EmbeddingBackendType = 'deterministic' | 'openai_compatible';

export interface VectorizationBackendConfig {
  readonly backendType: EmbeddingBackendType;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly endpoint?: string;
  readonly apiKey?: string;
  readonly organization?: string;
  readonly providerKey?: string;
  readonly documentPrefix?: string;
  readonly queryPrefix?: string;
  readonly queryInstruction?: string;
  readonly normalizeVectors: boolean;
  readonly batchSize: number;
  readonly concurrency: number;
  readonly retryMaxAttempts: number;
  readonly retryBaseDelayMs: number;
  readonly networkFailureMode?: EmbeddingNetworkFailureMode;
}

export interface VectorizationFactoryResult {
  readonly provider: EmbeddingProvider;
  readonly service: VectorizationService;
}

export const createVectorizationFromConfig = (
  config: VectorizationBackendConfig,
): VectorizationFactoryResult => {
  validateVectorizationBackendConfig(config);

  const formatter = createEmbeddingTextFormatter({
    documentPrefix: config.documentPrefix,
    queryPrefix: config.queryPrefix,
    queryInstruction:
      normalizeQueryInstruction(config.queryInstruction) ??
      (normalizeQueryInstruction(config.queryPrefix) === undefined
        ? resolveDefaultQueryInstructionForModel(config.modelKey)
        : undefined),
  });
  const provider =
    config.backendType === 'deterministic'
      ? createDeterministicEmbeddingProvider({
          providerKey: config.providerKey,
          modelKey: config.modelKey,
          dimensions: config.dimensions,
          l2Normalize: config.normalizeVectors,
          formatter,
        })
      : createOpenAiCompatibleEmbeddingProvider({
          providerKey: config.providerKey,
          modelKey: config.modelKey,
          dimensions: config.dimensions,
          endpoint: config.endpoint ?? '',
          apiKey: config.apiKey,
          organization: config.organization,
          formatter,
          normalizeOutput: false,
          networkFailureMode: config.networkFailureMode,
        });

  const runtimeConfig: VectorizationRuntimeConfig = {
    batchSize: config.batchSize,
    concurrency: config.concurrency,
    normalizeVectors: config.normalizeVectors,
    retryPolicy: {
      maxAttempts: config.retryMaxAttempts,
      baseDelayMs: config.retryBaseDelayMs,
    },
  };

  return {
    provider,
    service: createVectorizationService(provider, runtimeConfig),
  };
};

export const validateVectorizationBackendConfig = (
  config: VectorizationBackendConfig,
): void => {
  if (config.modelKey.trim().length === 0) {
    throw new Error('Vectorization modelKey must not be empty.');
  }

  if (config.dimensions <= 0) {
    throw new Error('Vectorization dimensions must be greater than zero.');
  }

  if (config.batchSize <= 0) {
    throw new Error('Vectorization batchSize must be greater than zero.');
  }

  if (config.concurrency <= 0) {
    throw new Error('Vectorization concurrency must be greater than zero.');
  }

  if (config.retryMaxAttempts <= 0) {
    throw new Error(
      'Vectorization retryMaxAttempts must be greater than zero.',
    );
  }

  if (config.retryBaseDelayMs < 0) {
    throw new Error(
      'Vectorization retryBaseDelayMs must be zero or positive.',
    );
  }

  if (
    config.backendType === 'openai_compatible' &&
    (config.endpoint ?? '').trim().length === 0
  ) {
    throw new Error(
      'Vectorization endpoint must be set for openai_compatible backend.',
    );
  }
};
