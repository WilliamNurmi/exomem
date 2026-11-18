export interface PreviewHighlight {
  readonly start: number;
  readonly end: number;
}

export interface PassagePreview {
  readonly text: string;
  readonly highlights?: readonly PreviewHighlight[];
}

interface NeedleMatchRange extends PreviewHighlight {
  readonly needle: string;
}

const ELLIPSIS = '…';
const MAX_MATCHES_PER_NEEDLE = 32;
const MIN_TOKEN_LENGTH = 3;

// Builds the passage preview window: when the query (or its tokens) occurs in
// the merged passage text beyond the head window, the preview centers on the
// match instead of head-truncating it away. Highlight offsets are relative to
// the returned preview text.
export const buildPassagePreview = (input: {
  readonly text: string;
  readonly query: string;
  readonly maxCharacters: number;
  readonly includeHighlights: boolean;
}): PassagePreview => {
  const matches = findQueryMatches({
    text: input.text,
    query: input.query,
  });
  const coreLength = Math.max(1, input.maxCharacters - 2 * ELLIPSIS.length);
  const anchor = selectAnchorRange({
    matches,
    coreLength,
  });
  const window = resolvePreviewWindow({
    textLength: input.text.length,
    maxCharacters: input.maxCharacters,
    anchor,
  });
  const prefix = window.start > 0 ? ELLIPSIS : '';
  const suffix = window.end < input.text.length ? ELLIPSIS : '';
  const text = `${prefix}${input.text.slice(window.start, window.end)}${suffix}`;
  const highlights = input.includeHighlights
    ? clipHighlightsToWindow({
        ranges: mergeOverlappingRanges(sortRanges(matches)),
        window,
        offset: prefix.length - window.start,
      })
    : undefined;

  return {
    text,
    highlights: highlights !== undefined && highlights.length > 0 ? highlights : undefined,
  };
};

const findQueryMatches = (input: {
  readonly text: string;
  readonly query: string;
}): readonly NeedleMatchRange[] => {
  const collapsed = input.query.trim().replace(/\s+/gu, ' ');

  if (collapsed.length === 0) {
    return [];
  }

  const phraseMatches = findNeedleRanges(input.text, collapsed);

  if (phraseMatches.length > 0) {
    return sortRanges(phraseMatches);
  }

  const tokens = Array.from(
    new Set(collapsed.split(' ').filter((token) => token.length >= MIN_TOKEN_LENGTH)),
  );

  return sortRanges(tokens.flatMap((token) => findNeedleRanges(input.text, token)));
};

// Stored text mixes NFC and NFD Unicode forms (macOS file-derived strings are
// NFD), so both variants of the needle are tried, mirroring lexical search.
const findNeedleRanges = (
  text: string,
  needle: string,
): readonly NeedleMatchRange[] => {
  const variants = Array.from(new Set([needle.normalize('NFC'), needle.normalize('NFD')]));

  return variants.flatMap((variant) =>
    Array.from(text.matchAll(new RegExp(escapeRegExp(variant), 'giu')))
      .slice(0, MAX_MATCHES_PER_NEEDLE)
      .map((match) => ({
        start: match.index,
        end: match.index + match[0].length,
        needle,
      })),
  );
};

// The anchor is the match whose centered preview window covers the most
// distinct query tokens, so token fallbacks land on the cluster that best
// resembles the query instead of the first stray token.
const selectAnchorRange = (input: {
  readonly matches: readonly NeedleMatchRange[];
  readonly coreLength: number;
}): PreviewHighlight | undefined => {
  const scored = input.matches.map((candidate) => {
    const windowStart = centeredWindowStart(candidate, input.coreLength);
    const windowEnd = windowStart + input.coreLength;
    const coveredNeedles = new Set(
      input.matches
        .filter((range) => range.start >= windowStart && range.end <= windowEnd)
        .map((range) => range.needle),
    );

    return {
      candidate,
      coverage: coveredNeedles.size,
    };
  });

  return scored.reduce<{ candidate: PreviewHighlight; coverage: number } | undefined>(
    (best, entry) =>
      best === undefined || entry.coverage > best.coverage ? entry : best,
    undefined,
  )?.candidate;
};

const centeredWindowStart = (
  range: PreviewHighlight,
  coreLength: number,
): number => {
  const matchLength = Math.min(range.end - range.start, coreLength);

  return Math.max(0, range.start - Math.floor((coreLength - matchLength) / 2));
};

const resolvePreviewWindow = (input: {
  readonly textLength: number;
  readonly maxCharacters: number;
  readonly anchor: PreviewHighlight | undefined;
}): { readonly start: number; readonly end: number } => {
  if (input.textLength <= input.maxCharacters) {
    return {
      start: 0,
      end: input.textLength,
    };
  }

  const headCoreLength = input.maxCharacters - ELLIPSIS.length;

  if (input.anchor === undefined || input.anchor.end <= headCoreLength) {
    return {
      start: 0,
      end: headCoreLength,
    };
  }

  const coreLength = Math.max(1, input.maxCharacters - 2 * ELLIPSIS.length);
  const end = Math.min(
    input.textLength,
    centeredWindowStart(input.anchor, coreLength) + coreLength,
  );

  return {
    start: Math.max(0, end - coreLength),
    end,
  };
};

const sortRanges = <T extends PreviewHighlight>(ranges: readonly T[]): readonly T[] =>
  ranges.slice().sort((left, right) => left.start - right.start || left.end - right.end);

const mergeOverlappingRanges = (
  sortedRanges: readonly PreviewHighlight[],
): readonly PreviewHighlight[] =>
  sortedRanges.reduce<readonly PreviewHighlight[]>((accumulator, range) => {
    if (accumulator.length === 0) {
      return [range];
    }

    const previous = accumulator[accumulator.length - 1];

    if (range.start > previous.end) {
      return [...accumulator, range];
    }

    return [
      ...accumulator.slice(0, -1),
      {
        start: previous.start,
        end: Math.max(previous.end, range.end),
      },
    ];
  }, []);

const clipHighlightsToWindow = (input: {
  readonly ranges: readonly PreviewHighlight[];
  readonly window: { readonly start: number; readonly end: number };
  readonly offset: number;
}): readonly PreviewHighlight[] =>
  input.ranges
    .filter((range) => range.end > input.window.start && range.start < input.window.end)
    .map((range) => ({
      start: Math.max(range.start, input.window.start) + input.offset,
      end: Math.min(range.end, input.window.end) + input.offset,
    }));

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
