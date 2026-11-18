import { TextUnit } from '../types';

interface TextSpan {
  readonly start: number;
  readonly end: number;
}

interface SpanWithStage extends TextSpan {
  readonly stage: 'paragraph' | 'line' | 'sentence' | 'hard';
}

export interface SingleTextWindowUnitInput {
  readonly sourceRecordVersionId: string;
  readonly unitKeyPrefix: string;
  readonly text: string;
  readonly maxUnitCharacters: number;
  readonly metadata?: Record<string, unknown>;
}

export const buildSingleTextWindowUnits = (
  input: SingleTextWindowUnitInput,
): readonly TextUnit[] => {
  const trimmedInput = trimSpan(input.text, 0, input.text.length);

  if (trimmedInput === undefined) {
    return [];
  }

  const splitByParagraph = splitOversizedSpans(
    input.text,
    [
      {
        ...trimmedInput,
        stage: 'paragraph',
      },
    ],
    input.maxUnitCharacters,
    splitByParagraphs,
    'paragraph',
  );
  const splitByLine = splitOversizedSpans(
    input.text,
    splitByParagraph,
    input.maxUnitCharacters,
    splitByLines,
    'line',
  );
  const splitBySentence = splitOversizedSpans(
    input.text,
    splitByLine,
    input.maxUnitCharacters,
    splitBySentences,
    'sentence',
  );
  const fullySplit = splitWithHardFallback(
    input.text,
    splitBySentence,
    input.maxUnitCharacters,
  );

  return fullySplit.map((span, index) => ({
    unitKey: `${input.unitKeyPrefix}:unit:${index}`,
    unitIndex: index,
    sourceRecordVersionId: input.sourceRecordVersionId,
    text: input.text.slice(span.start, span.end),
    charStart: span.start,
    charEnd: span.end,
    metadata: {
      ...(input.metadata ?? {}),
      unitization_stage: span.stage,
    },
  }));
};

const splitOversizedSpans = (
  fullText: string,
  spans: readonly SpanWithStage[],
  maxUnitCharacters: number,
  splitter: (fullText: string, span: TextSpan) => readonly TextSpan[],
  stage: SpanWithStage['stage'],
): readonly SpanWithStage[] =>
  spans.flatMap((span) => {
    if (span.end - span.start <= maxUnitCharacters) {
      return [span];
    }

    const splitSpans = splitter(fullText, span)
      .map((splitSpan) => trimSpan(fullText, splitSpan.start, splitSpan.end))
      .filter((splitSpan): splitSpan is TextSpan => splitSpan !== undefined);

    if (splitSpans.length <= 1) {
      return [span];
    }

    return splitSpans.map((splitSpan) => ({
      ...splitSpan,
      stage,
    }));
  });

const splitWithHardFallback = (
  fullText: string,
  spans: readonly SpanWithStage[],
  maxUnitCharacters: number,
): readonly SpanWithStage[] =>
  spans.flatMap((span) => {
    if (span.end - span.start <= maxUnitCharacters) {
      return [span];
    }

    return splitSpanHard(fullText, span, maxUnitCharacters).map((splitSpan) => ({
      ...splitSpan,
      stage: 'hard',
    }));
  });

const splitByParagraphs = (
  fullText: string,
  span: TextSpan,
): readonly TextSpan[] =>
  splitSpanByDelimiter(fullText, span, /\n\s*\n+/gu);

const splitByLines = (
  fullText: string,
  span: TextSpan,
): readonly TextSpan[] =>
  splitSpanByDelimiter(fullText, span, /\n+/gu);

const splitBySentences = (
  fullText: string,
  span: TextSpan,
): readonly TextSpan[] => {
  return splitSpanByDelimiter(fullText, span, /(?<=[.!?])\s+/gu);
};

const splitSpanByDelimiter = (
  fullText: string,
  span: TextSpan,
  delimiter: RegExp,
): readonly TextSpan[] => {
  const segmentText = fullText.slice(span.start, span.end);
  const matches = Array.from(segmentText.matchAll(delimiter));

  if (matches.length === 0) {
    return [span];
  }

  const splitResult = matches.reduce<{
    readonly spans: readonly TextSpan[];
    readonly cursor: number;
  }>(
    (accumulator, match) => {
      const matchIndex = match.index;
      const segmentStart = span.start + accumulator.cursor;
      const segmentEnd = span.start + matchIndex;

      return {
        spans: [
          ...accumulator.spans,
          {
            start: segmentStart,
            end: segmentEnd,
          },
        ],
        cursor: matchIndex + match[0].length,
      };
    },
    {
      spans: [],
      cursor: 0,
    },
  );

  return [
    ...splitResult.spans,
    {
      start: span.start + splitResult.cursor,
      end: span.end,
    },
  ];
};

const splitSpanHard = (
  fullText: string,
  span: TextSpan,
  maxUnitCharacters: number,
): readonly TextSpan[] => {
  // Mutating cursor keeps hard splitting linear for pathological long spans.
  let mutatingCursor = span.start;
  const spans: TextSpan[] = [];

  while (mutatingCursor < span.end) {
    const candidateEnd = Math.min(mutatingCursor + maxUnitCharacters, span.end);
    const hardBoundary = selectHardBoundary(fullText, mutatingCursor, candidateEnd);

    if (hardBoundary <= mutatingCursor) {
      break;
    }

    spans.push({
      start: mutatingCursor,
      end: hardBoundary,
    });
    mutatingCursor = hardBoundary;
  }

  if (spans.length === 0) {
    return [span];
  }

  return spans;
};

const selectHardBoundary = (
  fullText: string,
  start: number,
  candidateEnd: number,
): number => {
  if (candidateEnd >= fullText.length) {
    return candidateEnd;
  }

  const candidateSegment = fullText.slice(start, candidateEnd);
  const whitespaceOffsets = [
    candidateSegment.lastIndexOf('\n'),
    candidateSegment.lastIndexOf('\t'),
    candidateSegment.lastIndexOf(' '),
  ];
  const nearestWhitespaceOffset = Math.max(...whitespaceOffsets);

  if (nearestWhitespaceOffset <= 0) {
    return candidateEnd;
  }

  return start + nearestWhitespaceOffset + 1;
};

const trimSpan = (
  fullText: string,
  start: number,
  end: number,
): TextSpan | undefined => {
  const leadingTrimLength = fullText
    .slice(start, end)
    .match(/^\s*/u)?.[0].length ?? 0;
  const trailingTrimLength = fullText
    .slice(start, end)
    .match(/\s*$/u)?.[0].length ?? 0;
  const trimmedStart = start + leadingTrimLength;
  const trimmedEnd = end - trailingTrimLength;

  if (trimmedEnd <= trimmedStart) {
    return undefined;
  }

  return {
    start: trimmedStart,
    end: trimmedEnd,
  };
};
