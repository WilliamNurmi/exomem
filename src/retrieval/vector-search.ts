export type VectorSearchMode = 'hnsw' | 'exact';

export interface VectorSearchSettings {
  readonly mode: VectorSearchMode;
  readonly requestedLimit: number;
  readonly effectiveLimit: number;
  readonly hnswEfSearch: number | null;
  readonly sessionStatements: readonly string[];
}

export const parseVectorSearchMode = (value: string): VectorSearchMode => {
  if (value === 'hnsw' || value === 'exact') {
    return value;
  }

  throw new Error(`Invalid vector search mode "${value}". Expected "hnsw" or "exact".`);
};

export const resolveVectorSearchSettings = (options: {
  readonly mode: VectorSearchMode;
  readonly requestedLimit: number;
  readonly hnswEfSearchOverride?: number;
  readonly defaultHnswEfSearchMultiplier?: number;
  readonly defaultHnswEfSearchCap?: number;
}): VectorSearchSettings => {
  if (!Number.isInteger(options.requestedLimit) || options.requestedLimit <= 0) {
    throw new Error('requestedLimit must be a positive integer.');
  }

  if (
    options.hnswEfSearchOverride !== undefined &&
    (!Number.isInteger(options.hnswEfSearchOverride) || options.hnswEfSearchOverride <= 0)
  ) {
    throw new Error('hnswEfSearchOverride must be a positive integer.');
  }

  const multiplier = options.defaultHnswEfSearchMultiplier ?? 5;
  const cap = options.defaultHnswEfSearchCap ?? 1000;

  if (!Number.isInteger(multiplier) || multiplier <= 0) {
    throw new Error('defaultHnswEfSearchMultiplier must be a positive integer.');
  }

  if (!Number.isInteger(cap) || cap <= 0) {
    throw new Error('defaultHnswEfSearchCap must be a positive integer.');
  }

  if (options.mode === 'exact') {
    if (options.hnswEfSearchOverride !== undefined) {
      throw new Error('hnswEfSearchOverride is not supported in exact vector search mode.');
    }

    return {
      mode: 'exact',
      requestedLimit: options.requestedLimit,
      effectiveLimit: options.requestedLimit,
      hnswEfSearch: null,
      sessionStatements: [
        'SET LOCAL enable_indexscan = off',
        'SET LOCAL enable_bitmapscan = off',
        'SET LOCAL enable_indexonlyscan = off',
      ],
    };
  }

  const defaultEfSearch = Math.min(cap, options.requestedLimit * multiplier);
  const hnswEfSearch = options.hnswEfSearchOverride ?? defaultEfSearch;

  return {
    mode: 'hnsw',
    requestedLimit: options.requestedLimit,
    effectiveLimit: Math.min(options.requestedLimit, hnswEfSearch),
    hnswEfSearch,
    sessionStatements: [`SET LOCAL hnsw.ef_search = ${hnswEfSearch}`],
  };
};

