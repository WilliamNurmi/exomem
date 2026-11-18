export const toHalfvecLiteral = (vector: readonly number[]): string => {
  if (vector.length === 0) {
    throw new Error('Cannot build halfvec literal for empty vector.');
  }

  const hasInvalid = vector.some((value) => !Number.isFinite(value));

  if (hasInvalid) {
    throw new Error('Vector contains non-finite values (NaN/Infinity).');
  }

  return `[${vector.map((value) => String(value)).join(',')}]`;
};

