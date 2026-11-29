import { VectorizationService } from '../vectorization';

// Repeated listens have separate passages but identical catalog text needs only one inference.
export function reuseIdenticalTexts(service: VectorizationService): VectorizationService {
  return {
    ...service,
    vectorize: async (request) => {
      const unique = [...new Set(request.texts)];
      const result = await service.vectorize({ ...request, texts: unique });
      const vectors = new Map(unique.map((text, i) => [text, result.vectors[i]]));
      return {
        ...result,
        vectors: request.texts.map((text) => {
          const vector = vectors.get(text);
          if (!vector) throw new Error('Missing catalog embedding.');
          return vector;
        }),
      };
    },
  };
}
