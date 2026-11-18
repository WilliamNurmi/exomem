import { createRerankingTextFormatter } from './formatters';
import { RerankingProvider, RerankingTextFormatter } from './types';

export interface HttpRerankingProviderConfig {
  readonly providerKey?: string;
  readonly modelKey: string;
  readonly endpoint: string;
  readonly apiKey?: string;
  readonly timeoutMs?: number;
  readonly formatter?: RerankingTextFormatter;
  readonly additionalHeaders?: Record<string, string>;
}

export const createHttpRerankingProvider = (
  config: HttpRerankingProviderConfig,
): RerankingProvider => {
  if (config.modelKey.trim().length === 0) {
    throw new Error('Reranking modelKey must not be empty.');
  }

  if (config.endpoint.trim().length === 0) {
    throw new Error('Reranking endpoint must not be empty.');
  }

  if (config.timeoutMs !== undefined && (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 0)) {
    throw new Error('Reranking timeoutMs must be a non-negative integer.');
  }

  return {
    providerKey: config.providerKey ?? 'http_reranker',
    backendType: 'http',
    modelKey: config.modelKey,
    capabilities: {
      supportsBatching: true,
    },
    formatter: config.formatter ?? createRerankingTextFormatter({}),
    rerankBatch: async (query, documents) => {
      if (documents.length === 0) {
        return [];
      }

      const timeout = createTimeoutSignal(config.timeoutMs);

      try {
        const response = await executeRerankRequest({
          endpoint: config.endpoint,
          modelKey: config.modelKey,
          query,
          documents,
          signal: timeout.signal,
          headers: {
            'content-type': 'application/json',
            ...buildAuthHeaders(config),
            ...(config.additionalHeaders ?? {}),
          },
        });

        if (!response.ok) {
          const responseText = await response.text();

          throw new Error(
            `HTTP rerank request failed (${response.status} ${response.statusText}): ${responseText.slice(0, 500)}`,
          );
        }

        const parsed: unknown = await response.json();
        return parseRerankResponse(parsed, documents.length);
      } finally {
        timeout.cancel();
      }
    },
  };
};

const executeRerankRequest = async (options: {
  readonly endpoint: string;
  readonly modelKey: string;
  readonly query: string;
  readonly documents: readonly string[];
  readonly signal: AbortSignal | undefined;
  readonly headers: Readonly<Record<string, string>>;
}): Promise<Response> => {
  try {
    return await fetch(options.endpoint, {
      method: 'POST',
      signal: options.signal,
      headers: options.headers,
      body: JSON.stringify({
        model: options.modelKey,
        query: options.query,
        documents: options.documents,
      }),
    });
  } catch (error) {
    throw wrapTransportError({
      endpoint: options.endpoint,
      modelKey: options.modelKey,
      error,
    });
  }
};

const wrapTransportError = (options: {
  readonly endpoint: string;
  readonly modelKey: string;
  readonly error: unknown;
}): Error => {
  const code = extractErrorCode(options.error);
  const details = extractErrorMessage(options.error);
  const connectionHint = resolveConnectionHint(code, details);
  const message =
    `HTTP rerank request could not reach endpoint "${options.endpoint}" for model "${options.modelKey}". ` +
    `Transport error: ${details}.` +
    connectionHint;

  return new Error(message);
};

const extractErrorCode = (value: unknown): string | undefined => {
  if (!isObject(value)) {
    return undefined;
  }

  if (typeof value.code === 'string') {
    return value.code;
  }

  if (isObject(value.cause) && typeof value.cause.code === 'string') {
    return value.cause.code;
  }

  return undefined;
};

const extractErrorMessage = (value: unknown): string => {
  if (value instanceof Error) {
    const cause = (value as unknown as { cause?: unknown }).cause;

    if (isObject(cause) && typeof cause.message === 'string') {
      return cause.message;
    }

    return value.message;
  }

  return String(value);
};

const resolveConnectionHint = (code: string | undefined, details: string): string => {
  if (code === 'ECONNREFUSED') {
    return ' Start a reranker service at that endpoint or run with --rerank-backend-type=deterministic.';
  }

  if (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    return ' Verify the reranker endpoint is reachable and increase --rerank-timeout-ms if needed.';
  }

  if (details.toLowerCase().includes('aborted due to timeout')) {
    return ' Increase --rerank-timeout-ms or lower --rerank-concurrency for local model service runs.';
  }

  return '';
};

const buildAuthHeaders = (
  config: HttpRerankingProviderConfig,
): Record<string, string> =>
  config.apiKey === undefined ? {} : { authorization: `Bearer ${config.apiKey}` };

const createTimeoutSignal = (
  timeoutMs: number | undefined,
): { readonly signal: AbortSignal | undefined; readonly cancel: () => void } => {
  if (timeoutMs === undefined || timeoutMs <= 0) {
    return {
      signal: undefined,
      cancel: () => undefined,
    };
  }

  const timeoutFactory = (AbortSignal as unknown as { timeout?: (milliseconds: number) => AbortSignal })
    .timeout;

  if (typeof timeoutFactory === 'function') {
    return {
      signal: timeoutFactory(timeoutMs),
      cancel: () => {},
    };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  return {
    signal: controller.signal,
    cancel: () => {
      clearTimeout(timeoutId);
    },
  };
};

const parseRerankResponse = (
  value: unknown,
  expectedCount: number,
): readonly { readonly documentIndex: number; readonly score: number }[] => {
  if (!isRerankResponse(value)) {
    throw new Error('HTTP rerank response did not match expected schema.');
  }

  const ordered = value.data
    .slice()
    .sort((left, right) => left.index - right.index)
    .map((row) => ({
      documentIndex: row.index,
      score: row.score,
    }));

  if (ordered.length !== expectedCount) {
    throw new Error(
      `HTTP rerank response count mismatch. Expected ${expectedCount}, got ${ordered.length}.`,
    );
  }

  const indexMismatch = ordered.some(
    (row, index) => row.documentIndex !== index,
  );

  if (indexMismatch) {
    throw new Error('HTTP rerank response indices did not match expected order.');
  }

  return ordered;
};

const isRerankResponse = (
  value: unknown,
): value is {
  readonly data: readonly {
    readonly index: number;
    readonly score: number;
  }[];
} => {
  if (!isObject(value) || !Array.isArray(value.data)) {
    return false;
  }

  return value.data.every(
    (row) =>
      isObject(row) &&
      typeof row.index === 'number' &&
      typeof row.score === 'number' &&
      Number.isFinite(row.index) &&
      Number.isFinite(row.score),
  );
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;
