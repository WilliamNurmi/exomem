import { createDeterministicRerankingProvider } from './deterministic-reranking-provider';
import { createRerankingTextFormatter } from './formatters';
import { createHttpRerankingProvider } from './http-reranking-provider';
import { createRerankingService } from './service';
import { RerankingProvider, RerankingRuntimeConfig, RerankingService } from './types';

export type RerankingBackendType = 'deterministic' | 'http';

export type RerankScoreNormalization = 'none' | 'min_max';

export interface RerankingBackendConfig {
  readonly backendType: RerankingBackendType;
  readonly modelKey: string;
  readonly endpoint?: string;
  readonly apiKey?: string;
  readonly timeoutMs?: number;
  readonly providerKey?: string;
  readonly queryPrefix?: string;
  readonly documentPrefix?: string;
  readonly additionalHeaders?: Record<string, string>;
  readonly batchSize: number;
  readonly concurrency: number;
  readonly retryMaxAttempts: number;
  readonly retryBaseDelayMs: number;
  readonly scoreNormalization: RerankScoreNormalization;
}

export interface RerankingFactoryResult {
  readonly provider: RerankingProvider;
  readonly service: RerankingService;
  readonly scoreNormalization: RerankScoreNormalization;
}

export const createRerankingFromConfig = (
  config: RerankingBackendConfig,
): RerankingFactoryResult => {
  validateRerankingBackendConfig(config);

  const formatter = createRerankingTextFormatter({
    queryPrefix: config.queryPrefix,
    documentPrefix: config.documentPrefix,
  });
  const provider =
    config.backendType === 'deterministic'
      ? createDeterministicRerankingProvider({
          providerKey: config.providerKey,
          modelKey: config.modelKey,
          formatter,
        })
      : createHttpRerankingProvider({
          providerKey: config.providerKey,
          modelKey: config.modelKey,
          endpoint: config.endpoint ?? '',
          apiKey: config.apiKey,
          timeoutMs: config.timeoutMs ?? 30_000,
          formatter,
          additionalHeaders: config.additionalHeaders,
        });

  const runtimeConfig: RerankingRuntimeConfig = {
    batchSize: config.batchSize,
    concurrency: config.concurrency,
    retryPolicy: {
      maxAttempts: config.retryMaxAttempts,
      baseDelayMs: config.retryBaseDelayMs,
    },
  };

  return {
    provider,
    service: createRerankingService(provider, runtimeConfig),
    scoreNormalization: config.scoreNormalization,
  };
};

export const validateRerankingBackendConfig = (
  config: RerankingBackendConfig,
): void => {
  if (config.modelKey.trim().length === 0) {
    throw new Error('Reranking modelKey must not be empty.');
  }

  if (!Number.isInteger(config.batchSize) || config.batchSize <= 0) {
    throw new Error('Reranking batchSize must be a positive integer.');
  }

  if (!Number.isInteger(config.concurrency) || config.concurrency <= 0) {
    throw new Error('Reranking concurrency must be a positive integer.');
  }

  if (!Number.isInteger(config.retryMaxAttempts) || config.retryMaxAttempts <= 0) {
    throw new Error('Reranking retryMaxAttempts must be a positive integer.');
  }

  if (!Number.isInteger(config.retryBaseDelayMs) || config.retryBaseDelayMs < 0) {
    throw new Error('Reranking retryBaseDelayMs must be zero or positive.');
  }

  if (config.timeoutMs !== undefined && (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 0)) {
    throw new Error('Reranking timeoutMs must be a non-negative integer.');
  }

  if (config.backendType === 'http' && (config.endpoint ?? '').trim().length === 0) {
    throw new Error('Reranking endpoint must be set for http backend.');
  }
};
