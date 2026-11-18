import { createEmbeddingTextFormatter } from './formatters';
import {
  EmbeddingProvider,
  EmbeddingTextFormatter,
} from './types';

export type EmbeddingNetworkFailureMode = 'retry-indefinitely' | 'fail-fast';

export interface OpenAiCompatibleEmbeddingProviderConfig {
  readonly providerKey?: string;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly endpoint: string;
  readonly apiKey?: string;
  readonly organization?: string;
  readonly formatter?: EmbeddingTextFormatter;
  readonly normalizeOutput?: boolean;
  readonly additionalHeaders?: Record<string, string>;
  readonly networkFailureMode?: EmbeddingNetworkFailureMode;
}

interface EmbeddingServiceHealth {
  readonly device: string;
}

const HEALTHZ_TIMEOUT_MS = 10_000;
const EMBEDDING_REQUEST_TIMEOUT_MS = 30 * 60_000;
const MPS_EMBEDDING_REQUEST_TIMEOUT_MS = 30 * 60_000;
const NETWORK_RETRY_INITIAL_DELAY_MS = 5_000;
const NETWORK_RETRY_MAX_DELAY_MS = 5 * 60_000;
const NETWORK_RETRY_LOG_INTERVAL = 10;

export const createOpenAiCompatibleEmbeddingProvider = (
  config: OpenAiCompatibleEmbeddingProviderConfig,
): EmbeddingProvider => {
  if (config.dimensions <= 0) {
    throw new Error('Embedding dimensions must be greater than zero.');
  }

  if (config.endpoint.trim().length === 0) {
    throw new Error('OpenAI-compatible embedding endpoint must not be empty.');
  }

  const endpoint = config.endpoint.trim();
  // Memoized because embedBatch can be invoked many times during ingestion.
  let mutatingCachedHealth: Promise<EmbeddingServiceHealth | undefined> | undefined;
  const getHealth = async (): Promise<EmbeddingServiceHealth | undefined> => {
    if (mutatingCachedHealth !== undefined) {
      return mutatingCachedHealth;
    }

    if (!shouldProbeHealth(endpoint)) {
      mutatingCachedHealth = Promise.resolve(undefined);
      return mutatingCachedHealth;
    }

    const healthUrl = resolveHealthzUrl(endpoint);

    if (healthUrl === undefined) {
      mutatingCachedHealth = Promise.resolve(undefined);
      return mutatingCachedHealth;
    }

    mutatingCachedHealth = fetchWithTimeout(
      healthUrl,
      { method: 'GET' },
      HEALTHZ_TIMEOUT_MS,
    )
      .then(async (response): Promise<EmbeddingServiceHealth | undefined> => {
        if (!response.ok) {
          return undefined;
        }

        const parsedResponse: unknown = await response.json();
        return parseHealthResponse(parsedResponse);
      })
      .catch(() => {
        mutatingCachedHealth = undefined;
        return undefined;
      });

    return mutatingCachedHealth;
  };

  return {
    providerKey: config.providerKey ?? 'openai_compatible_http',
    backendType: 'openai_compatible',
    modelKey: config.modelKey,
    dimensions: config.dimensions,
    capabilities: {
      supportsBatching: true,
      supportsQueryEmbedding: true,
      expectedDimensions: config.dimensions,
      l2Normalized: config.normalizeOutput ?? false,
    },
    formatter: config.formatter ?? createEmbeddingTextFormatter({}),
    embedBatch: async (inputs): Promise<readonly (readonly number[])[]> => {
      if (inputs.length === 0) {
        return [];
      }

      const health = await getHealth();
      const requestTimeoutMs =
        health?.device === 'mps'
          ? MPS_EMBEDDING_REQUEST_TIMEOUT_MS
          : EMBEDDING_REQUEST_TIMEOUT_MS;
      const vectors = await embedBatchWithRetryOnNetworkFailure({
        endpoint,
        inputs,
        config,
        timeoutMs: requestTimeoutMs,
      });

      return (config.normalizeOutput ?? false)
        ? vectors.map((vector) => normalizeVector(vector))
        : vectors;
    },
  };
};

const resolveHealthzUrl = (endpoint: string): string | undefined => {
  try {
    return new URL('/healthz', endpoint).toString();
  } catch {
    return undefined;
  }
};

const shouldProbeHealth = (endpoint: string): boolean => {
  try {
    const url = new URL(endpoint);
    const hostname = url.hostname.toLowerCase();

    if (hostname === 'api.openai.com' || hostname.endsWith('.openai.com')) {
      return false;
    }

    if (
      hostname.endsWith('.openai.azure.com') ||
      hostname === 'openai.azure.com'
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
};

const parseHealthResponse = (
  value: unknown,
): EmbeddingServiceHealth | undefined => {
  if (!isObject(value)) {
    return undefined;
  }

  const device = value.device;

  if (typeof device !== 'string' || device.trim().length === 0) {
    return undefined;
  }

  return { device };
};

const buildAuthHeaders = (
  config: OpenAiCompatibleEmbeddingProviderConfig,
): Record<string, string> => ({
  ...(config.apiKey === undefined ? {} : { authorization: `Bearer ${config.apiKey}` }),
  ...(config.organization === undefined
    ? {}
    : { 'openai-organization': config.organization }),
});

const embedBatchOnce = async (
  endpoint: string,
  inputs: readonly string[],
  config: OpenAiCompatibleEmbeddingProviderConfig,
  timeoutMs: number,
): Promise<readonly (readonly number[])[]> => {
  const response = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...buildAuthHeaders(config),
        ...(config.additionalHeaders ?? {}),
      },
      body: JSON.stringify({
        model: config.modelKey,
        input: inputs,
      }),
    },
    timeoutMs,
  );

  if (!response.ok) {
    const responseText = await response.text();

    throw new Error(
      `OpenAI-compatible embedding request failed (${response.status} ${response.statusText}): ${responseText.slice(0, 500)}`,
    );
  }

  const parsedResponse: unknown = await response.json();
  return parseEmbeddingResponse(parsedResponse, inputs.length);
};

const embedBatchWithRetryOnNetworkFailure = async (options: {
  readonly endpoint: string;
  readonly inputs: readonly string[];
  readonly config: OpenAiCompatibleEmbeddingProviderConfig;
  readonly timeoutMs: number;
}): Promise<readonly (readonly number[])[]> => {
  const attemptEmbed = async (
    attemptNumber: number,
  ): Promise<readonly (readonly number[])[]> => {
    try {
      return await embedBatchOnce(
        options.endpoint,
        options.inputs,
        options.config,
        options.timeoutMs,
      );
    } catch (error) {
      if (!isRetryableNetworkFailure(error)) {
        throw error;
      }

      if ((options.config.networkFailureMode ?? 'retry-indefinitely') === 'fail-fast') {
        throw new Error(
          buildUnreachableEmbeddingServiceMessage(options.endpoint, error),
        );
      }

      const retryDelayMs = computeRetryDelayMs(attemptNumber);
      logNetworkRetry({
        attemptNumber,
        retryDelayMs,
        endpoint: options.endpoint,
        error,
      });
      await sleep(retryDelayMs);

      return attemptEmbed(attemptNumber + 1);
    }
  };

  return attemptEmbed(1);
};

const buildUnreachableEmbeddingServiceMessage = (
  endpoint: string,
  error: unknown,
): string => {
  const errorSummary =
    error instanceof Error ? `${error.name}: ${error.message}` : String(error);

  return (
    `Embedding service at ${endpoint} is unreachable (${errorSummary}). ` +
    'If the local embedding service is not running, start it in a detached ' +
    'screen session from the exomem repo root: screen -dmS exomem-embed pnpm embed:service ' +
    '(check with: screen -ls), then retry.'
  );
};

const isRetryableNetworkFailure = (error: unknown): boolean => {
  if (!(error instanceof Error)) {
    return false;
  }

  if (error.name === 'AbortError') {
    return true;
  }

  const normalizedMessage = error.message.toLowerCase();

  return (
    normalizedMessage.includes('fetch failed') ||
    normalizedMessage.includes('failed to fetch') ||
    normalizedMessage.includes('network error') ||
    normalizedMessage.includes('networkerror') ||
    normalizedMessage.includes('econnrefused') ||
    normalizedMessage.includes('econnreset') ||
    normalizedMessage.includes('etimedout') ||
    normalizedMessage.includes('timed out') ||
    normalizedMessage.includes('aborted')
  );
};

const computeRetryDelayMs = (attemptNumber: number): number => {
  const exponent = Math.min(6, Math.max(0, attemptNumber - 1));
  const uncappedDelayMs = NETWORK_RETRY_INITIAL_DELAY_MS * 2 ** exponent;
  const cappedDelayMs = Math.min(NETWORK_RETRY_MAX_DELAY_MS, uncappedDelayMs);
  const jitterMultiplier = 0.8 + Math.random() * 0.4;

  return Math.round(cappedDelayMs * jitterMultiplier);
};

const logNetworkRetry = (input: {
  readonly attemptNumber: number;
  readonly retryDelayMs: number;
  readonly endpoint: string;
  readonly error: unknown;
}): void => {
  const shouldLogAttempt =
    input.attemptNumber === 1 ||
    input.attemptNumber % NETWORK_RETRY_LOG_INTERVAL === 0;

  if (!shouldLogAttempt) {
    return;
  }

  const errorSummary =
    input.error instanceof Error
      ? `${input.error.name}: ${input.error.message}`
      : String(input.error);

  process.stderr.write(
    `Embedding request network failure (attempt=${input.attemptNumber}, next_delay_ms=${input.retryDelayMs}) endpoint=${input.endpoint}; retrying indefinitely: ${errorSummary}\n`,
  );
};

const fetchWithTimeout = async (
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
};

const sleep = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

const parseEmbeddingResponse = (
  value: unknown,
  expectedCount: number,
): readonly (readonly number[])[] => {
  if (!isOpenAiEmbeddingResponse(value)) {
    throw new Error('OpenAI-compatible embedding response did not match expected schema.');
  }

  const orderedRows = value.data
    .slice()
    .sort((left, right) => left.index - right.index)
    .map((row) => row.embedding);

  if (orderedRows.length !== expectedCount) {
    throw new Error(
      `OpenAI-compatible embedding response count mismatch. Expected ${expectedCount}, got ${orderedRows.length}.`,
    );
  }

  return orderedRows;
};

const isOpenAiEmbeddingResponse = (
  value: unknown,
): value is {
  readonly data: readonly {
    readonly index: number;
    readonly embedding: readonly number[];
  }[];
} => {
  if (!isObject(value) || !Array.isArray(value.data)) {
    return false;
  }

  return value.data.every(
    (row) =>
      isObject(row) &&
      typeof row.index === 'number' &&
      Array.isArray(row.embedding) &&
      row.embedding.every((item) => typeof item === 'number'),
  );
};

const isObject = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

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
