export const splitIntoBatches = <T>(
  items: readonly T[],
  batchSize: number,
): readonly (readonly T[])[] => {
  if (batchSize <= 0) {
    throw new Error('batchSize must be greater than zero.');
  }

  const batchCount = Math.ceil(items.length / batchSize);

  return Array.from({ length: batchCount }, (_, batchIndex) =>
    items.slice(batchIndex * batchSize, batchIndex * batchSize + batchSize),
  );
};
