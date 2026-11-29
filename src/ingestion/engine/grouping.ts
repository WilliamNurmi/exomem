export const indexByKey = <T>(
  values: readonly T[],
  selectKey: (value: T) => string
): Readonly<Record<string, T | undefined>> => {
  const byKey = new Map<string, T>();

  values.forEach((value) => {
    byKey.set(selectKey(value), value);
  });

  return Object.fromEntries(byKey);
};

export const groupByToMap = <T>(
  values: readonly T[],
  selectKey: (value: T) => string
): ReadonlyMap<string, readonly T[]> => {
  const byKey = new Map<string, T[]>();

  values.forEach((value) => {
    const key = selectKey(value);
    const group = byKey.get(key);

    if (group === undefined) {
      byKey.set(key, [value]);
      return;
    }

    group.push(value);
  });

  return byKey;
};

export const groupByKey = <T>(
  values: readonly T[],
  selectKey: (value: T) => string
): Readonly<Record<string, readonly T[] | undefined>> =>
  Object.fromEntries(groupByToMap(values, selectKey));

export const uniqueStrings = (values: readonly string[]): readonly string[] => [
  ...new Set(values),
];

export const countByKey = <T>(
  values: readonly T[],
  selectKey: (value: T) => string
): Readonly<Record<string, number>> => {
  const byKey = new Map<string, number>();

  values.forEach((value) => {
    const key = selectKey(value);
    byKey.set(key, (byKey.get(key) ?? 0) + 1);
  });

  return Object.fromEntries(byKey);
};
