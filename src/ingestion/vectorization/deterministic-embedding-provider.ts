import { sha256Hex } from '../shared/hash';

import { createEmbeddingTextFormatter } from './formatters';
import {
  EmbeddingProvider,
  EmbeddingTextFormatter,
} from './types';

export const DETERMINISTIC_MODEL_KEY = 'deterministic_hash_v1';

export interface DeterministicEmbeddingProviderConfig {
  readonly providerKey?: string;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly l2Normalize?: boolean;
  readonly formatter?: EmbeddingTextFormatter;
}

export const createDeterministicEmbeddingProvider = (
  configOrModelKey: DeterministicEmbeddingProviderConfig | string,
  maybeDimensions?: number,
): EmbeddingProvider => {
  const config =
    typeof configOrModelKey === 'string'
      ? {
          modelKey: configOrModelKey,
          dimensions: maybeDimensions ?? 0,
        }
      : configOrModelKey;

  if (config.dimensions <= 0) {
    throw new Error('Embedding dimensions must be greater than zero.');
  }

  return {
    providerKey: config.providerKey ?? 'deterministic_hash_embedding',
    backendType: 'deterministic',
    modelKey: config.modelKey,
    dimensions: config.dimensions,
    capabilities: {
      supportsBatching: true,
      supportsQueryEmbedding: true,
      expectedDimensions: config.dimensions,
      l2Normalized: config.l2Normalize ?? true,
    },
    formatter: config.formatter ?? createEmbeddingTextFormatter({}),
    embedBatch: (inputs): Promise<readonly (readonly number[])[]> =>
      Promise.resolve(
        inputs.map((input) =>
          maybeNormalizeVector(
            Array.from({ length: config.dimensions }, (_, index) =>
              hashToUnitFloat(`${config.modelKey}:${index}:${input}`),
            ),
            config.l2Normalize ?? true,
          ),
        ),
      ),
  };
};

const maybeNormalizeVector = (
  values: readonly number[],
  shouldNormalize: boolean,
): readonly number[] => {
  if (!shouldNormalize) {
    return values;
  }

  const sumSquares = values.reduce<number>(
    (sum, value) => sum + value * value,
    0,
  );

  if (sumSquares === 0) {
    return values;
  }

  const norm = Math.sqrt(sumSquares);

  return values.map((value) => value / norm);
};

const hashToUnitFloat = (value: string): number => {
  const hash = sha256Hex(value);
  const intValue = Number.parseInt(hash.slice(0, 8), 16);
  const scaled = intValue / 0xffffffff;

  return scaled * 2 - 1;
};
