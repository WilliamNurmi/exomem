export const stableJsonStringify = (value: unknown): string =>
  JSON.stringify(sortJsonValueDeep(value));

const sortJsonValueDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortJsonValueDeep);
  }

  if (value === null || typeof value !== 'object' || value instanceof Date) {
    return value;
  }

  return Object.keys(value)
    .sort((left, right) => left.localeCompare(right))
    .reduce<Record<string, unknown>>(
      (accumulator, key) => ({
        ...accumulator,
        [key]: sortJsonValueDeep((value as Record<string, unknown>)[key]),
      }),
      {},
    );
};
