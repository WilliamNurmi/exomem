const THREAD_SLUG_NUMERIC_SUFFIX_REGEX = /_(\d+)$/;
const THREAD_SLUG_NUMERIC_ONLY_REGEX = /^\d+$/;

export const extractMessengerThreadSlugFromThreadPath = (
  threadPath: string,
): string => {
  const parts = threadPath.split('/').filter((part) => part.length > 0);
  const slug: string | undefined =
    parts.length === 0 ? undefined : parts[parts.length - 1];

  if (slug === undefined) {
    throw new Error(
      `Invalid Messenger thread_path "${threadPath}" (expected at least one path segment).`,
    );
  }

  return slug;
};

export const extractMessengerThreadExternalIdFromThreadPath = (
  threadPath: string,
): string => {
  const slug = extractMessengerThreadSlugFromThreadPath(threadPath);
  const suffixMatch = slug.match(THREAD_SLUG_NUMERIC_SUFFIX_REGEX);

  if (suffixMatch !== null) {
    return suffixMatch[1];
  }

  if (THREAD_SLUG_NUMERIC_ONLY_REGEX.test(slug)) {
    return slug;
  }

  throw new Error(
    `Unsupported Messenger thread_path "${threadPath}" (expected thread slug to end with _<digits> or be numeric-only).`,
  );
};
