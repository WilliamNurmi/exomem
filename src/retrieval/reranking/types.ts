export interface RerankingTextFormatter {
  readonly formatQuery: (text: string) => string;
  readonly formatDocument: (text: string) => string;
}

export interface RerankingProviderCapabilities {
  readonly supportsBatching: boolean;
}

export interface RerankingProvider {
  readonly providerKey: string;
  readonly backendType: string;
  readonly modelKey: string;
  readonly capabilities: RerankingProviderCapabilities;
  readonly formatter: RerankingTextFormatter;
  readonly rerankBatch: (
    query: string,
    documents: readonly string[],
  ) => Promise<readonly { readonly documentIndex: number; readonly score: number }[]>;
}

export interface RerankingRetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
}

export interface RerankingRuntimeConfig {
  readonly batchSize: number;
  readonly concurrency: number;
  readonly retryPolicy: RerankingRetryPolicy;
}

export interface RerankingRequest {
  readonly queryText: string;
  readonly documents: readonly string[];
}

export interface RerankingResultRow {
  readonly documentIndex: number;
  readonly score: number;
}

export interface RerankingService {
  readonly provider: RerankingProvider;
  readonly config: RerankingRuntimeConfig;
  readonly rerank: (
    request: RerankingRequest,
  ) => Promise<readonly RerankingResultRow[]>;
}

