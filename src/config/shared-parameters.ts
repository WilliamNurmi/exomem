import type { EmbeddingBackendType } from '../ingestion/vectorization/config';
import { DETERMINISTIC_MODEL_KEY } from '../ingestion/vectorization/deterministic-embedding-provider';
import { getSharedParameterDefinition } from './parameter-registry';

const embeddingModel = getSharedParameterDefinition('embeddingModelName');
if (typeof embeddingModel.default !== 'string' || embeddingModel.default.trim().length === 0) {
  throw new Error('The shared embeddingModelName parameter needs a non-empty model name.');
}

export const DEFAULT_SHARED_EMBEDDING_MODEL_NAME = embeddingModel.default;

export const defaultEmbeddingModelName = (backend: EmbeddingBackendType): string =>
  backend === 'deterministic' ? DETERMINISTIC_MODEL_KEY : DEFAULT_SHARED_EMBEDDING_MODEL_NAME;
