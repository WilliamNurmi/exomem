import { createRerankingTextFormatter } from './formatters';
import { RerankingProvider, RerankingTextFormatter } from './types';

export interface DeterministicRerankingProviderConfig {
  readonly providerKey?: string;
  readonly modelKey: string;
  readonly formatter?: RerankingTextFormatter;
}

export const createDeterministicRerankingProvider = (
  config: DeterministicRerankingProviderConfig,
): RerankingProvider => {
  if (config.modelKey.trim().length === 0) {
    throw new Error('Reranking modelKey must not be empty.');
  }

  return {
    providerKey: config.providerKey ?? 'deterministic_reranker_v1',
    backendType: 'deterministic',
    modelKey: config.modelKey,
    capabilities: {
      supportsBatching: true,
    },
    formatter: config.formatter ?? createRerankingTextFormatter({}),
    rerankBatch: (
      query,
      documents,
    ): Promise<readonly { readonly documentIndex: number; readonly score: number }[]> =>
      Promise.resolve(
        documents.map((document, index) => ({
          documentIndex: index,
          score: scoreByTokenOverlap(query, document),
        })),
      ),
  };
};

const scoreByTokenOverlap = (query: string, document: string): number => {
  const queryTokens = tokenize(query);
  const docTokens = tokenize(document);

  if (queryTokens.size === 0 || docTokens.size === 0) {
    return 0;
  }

  const intersectionCount = Array.from(queryTokens).reduce(
    (count, token) => (docTokens.has(token) ? count + 1 : count),
    0,
  );

  return intersectionCount / Math.sqrt(queryTokens.size * docTokens.size);
};

const tokenize = (text: string): ReadonlySet<string> => {
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim();

  if (normalized.length === 0) {
    return new Set();
  }

  return normalized
    .split(/\s+/u)
    .filter((token) => token.length > 0)
    .reduce<Set<string>>((accumulator, token) => {
      accumulator.add(token);
      return accumulator;
    }, new Set<string>());
};
