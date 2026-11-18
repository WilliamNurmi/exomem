import { RerankingTextFormatter } from './types';

export interface RerankingFormatterConfig {
  readonly queryPrefix?: string;
  readonly documentPrefix?: string;
}

export const createRerankingTextFormatter = (
  config: RerankingFormatterConfig,
): RerankingTextFormatter => ({
  formatQuery: (text: string): string => formatWithPrefix(config.queryPrefix, text),
  formatDocument: (text: string): string =>
    formatWithPrefix(config.documentPrefix, text),
});

const formatWithPrefix = (prefix: string | undefined, text: string): string => {
  const trimmedPrefix = prefix?.trim() ?? '';

  if (trimmedPrefix.length === 0) {
    return text;
  }

  return `${trimmedPrefix} ${text}`;
};

