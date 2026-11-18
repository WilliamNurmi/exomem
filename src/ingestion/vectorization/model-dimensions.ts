import { EmbeddingBackendType } from './config';
import { DETERMINISTIC_MODEL_KEY } from './deterministic-embedding-provider';
import { HARRIER_OSS_06B_MODEL_KEY } from './query-instructions';

interface ResolveEmbeddingDimensionsInput {
  readonly embeddingBackendType: EmbeddingBackendType;
  readonly embeddingModelName: string;
  readonly embeddingDimensionsOverride?: number;
}

const DEFAULT_DETERMINISTIC_DIMENSIONS = 384;

const KNOWN_EMBEDDING_DIMENSIONS_BY_MODEL_NAME: Readonly<Partial<Record<string, number>>> = {
  [HARRIER_OSS_06B_MODEL_KEY]: 1024,
  'Qwen/Qwen3-Embedding-0.6B': 1024,
  'Qwen/Qwen3-Embedding-4B': 2560,
  'Qwen/Qwen3-Embedding-8B': 4096,
  'sentence-transformers/all-MiniLM-L6-v2': 384,
  [DETERMINISTIC_MODEL_KEY]: DEFAULT_DETERMINISTIC_DIMENSIONS,
};

export const resolveEmbeddingDimensions = (
  input: ResolveEmbeddingDimensionsInput,
): number => {
  if (input.embeddingDimensionsOverride !== undefined) {
    return validateExplicitDimensions(input.embeddingDimensionsOverride);
  }

  const knownDimensions =
    KNOWN_EMBEDDING_DIMENSIONS_BY_MODEL_NAME[input.embeddingModelName];

  if (knownDimensions !== undefined) {
    return knownDimensions;
  }

  if (input.embeddingBackendType === 'deterministic') {
    return DEFAULT_DETERMINISTIC_DIMENSIONS;
  }

  throw new Error(
    `Embedding dimensions are not known for model "${input.embeddingModelName}". Set --embedding-dimensions (or EMBEDDING_DIMENSIONS). Known models: ${formatKnownModelDimensions()}.`,
  );
};

const validateExplicitDimensions = (value: number): number => {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(
      `Embedding dimensions override must be a positive integer, got "${value}".`,
    );
  }

  return value;
};

const formatKnownModelDimensions = (): string =>
  Object.entries(KNOWN_EMBEDDING_DIMENSIONS_BY_MODEL_NAME)
    .map(([modelName, dimensions]) => `${modelName}=${dimensions}`)
    .join(', ');
