import {
  formatInstructionalQuery,
  normalizeQueryInstruction,
} from './query-instructions';
import { EmbeddingQueryFormatOptions, EmbeddingTextFormatter } from './types';

export interface EmbeddingFormatterConfig {
  readonly documentPrefix?: string;
  readonly queryPrefix?: string;
  readonly queryInstruction?: string;
}

export const createEmbeddingTextFormatter = (
  config: EmbeddingFormatterConfig,
): EmbeddingTextFormatter => ({
  formatDocument: (text: string): string =>
    formatWithPrefix(config.documentPrefix, text),
  formatQuery: (
    text: string,
    options?: EmbeddingQueryFormatOptions,
  ): string => {
    const queryInstruction =
      normalizeQueryInstruction(options?.queryInstruction) ??
      normalizeQueryInstruction(config.queryInstruction);

    return queryInstruction === undefined
      ? formatWithPrefix(config.queryPrefix, text)
      : formatInstructionalQuery({
          instruction: queryInstruction,
          query: text,
        });
  },
});

const formatWithPrefix = (prefix: string | undefined, text: string): string => {
  const trimmedPrefix = prefix?.trim() ?? '';

  if (trimmedPrefix.length === 0) {
    return text;
  }

  return `${trimmedPrefix} ${text}`;
};
