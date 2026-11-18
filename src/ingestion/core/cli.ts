export const parseCliArgs = (argv: readonly string[]): Map<string, string | boolean> =>
  argv.reduce<Map<string, string | boolean>>((accumulator, rawArg) => {
    if (!rawArg.startsWith('--')) {
      return accumulator;
    }

    const withoutPrefix = rawArg.slice(2);
    const [rawKey, ...rawValueParts] = withoutPrefix.split('=');

    if (rawKey.length === 0) {
      return accumulator;
    }

    const value = rawValueParts.length === 0 ? true : rawValueParts.join('=');
    accumulator.set(rawKey, value);

    return accumulator;
  }, new Map<string, string | boolean>());

export const readStringArg = (
  args: Map<string, string | boolean>,
  key: string,
): string | undefined => {
  const value = args.get(key);

  if (typeof value === 'string') {
    return value;
  }

  return undefined;
};

export const readNumberArg = (
  args: Map<string, string | boolean>,
  key: string,
): number | undefined => {
  const value = readStringArg(args, key);

  if (value === undefined) {
    return undefined;
  }

  const parsed = Number(value);

  if (!Number.isFinite(parsed)) {
    throw new Error(`Expected --${key}=<number>, but got "${value}".`);
  }

  return parsed;
};

export const readBooleanArg = (
  args: Map<string, string | boolean>,
  key: string,
): boolean => {
  const value = args.get(key);

  if (value === undefined) {
    return false;
  }

  if (value === true) {
    return true;
  }

  if (typeof value !== 'string') {
    return false;
  }

  if (value.toLowerCase() === 'true') {
    return true;
  }

  if (value.toLowerCase() === 'false') {
    return false;
  }

  throw new Error(`Expected --${key}=true|false, but got "${value}".`);
};
