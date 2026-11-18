export const minMaxNormalize = (
  values: readonly number[],
): readonly number[] => {
  if (values.length === 0) {
    return [];
  }

  const hasInvalid = values.some((value) => !Number.isFinite(value));

  if (hasInvalid) {
    throw new Error('Cannot normalize non-finite scores.');
  }

  const min = values.reduce(
    (accumulator, value) => (value < accumulator ? value : accumulator),
    values[0],
  );
  const max = values.reduce(
    (accumulator, value) => (value > accumulator ? value : accumulator),
    values[0],
  );

  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    throw new Error('Cannot normalize non-finite scores.');
  }

  if (min === max) {
    return values.map(() => 1);
  }

  return values.map((value) => (value - min) / (max - min));
};

export const computeLinearBlendWeight = (options: {
  readonly rank: number;
  readonly total: number;
  readonly minWeight: number;
  readonly maxWeight: number;
}): number => {
  if (!Number.isInteger(options.rank) || options.rank <= 0) {
    throw new Error('rank must be a positive integer.');
  }

  if (!Number.isInteger(options.total) || options.total <= 0) {
    throw new Error('total must be a positive integer.');
  }

  if (!Number.isFinite(options.minWeight) || !Number.isFinite(options.maxWeight)) {
    throw new Error('Blend weights must be finite numbers.');
  }

  if (options.minWeight < 0 || options.minWeight > 1) {
    throw new Error('minWeight must be between 0 and 1.');
  }

  if (options.maxWeight < 0 || options.maxWeight > 1) {
    throw new Error('maxWeight must be between 0 and 1.');
  }

  if (options.minWeight > options.maxWeight) {
    throw new Error('minWeight must be <= maxWeight.');
  }

  const denominator = Math.max(1, options.total - 1);
  const position = (options.rank - 1) / denominator;

  return options.minWeight + (options.maxWeight - options.minWeight) * position;
};
