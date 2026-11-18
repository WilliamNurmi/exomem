import { normalizeText } from '../shared/text-normalization';

const ROAM_REMOVABLE_FORMATTING_PATTERNS = [
  /\^\^([\s\S]+?)\^\^/g,
  /\*\*([\s\S]+?)\*\*/g,
  /__([\s\S]+?)__/g,
] as const;

const MAX_MARKUP_STRIP_PASSES = 8;

export const normalizeRoamRenderedText = (rawText: string): string =>
  normalizeText(stripRoamFormattingMarkup(rawText)).normalizedText;

const stripRoamFormattingMarkup = (value: string): string =>
  stripRoamFormattingMarkupRecursively(value, MAX_MARKUP_STRIP_PASSES);

const stripRoamFormattingMarkupRecursively = (
  value: string,
  remainingPasses: number,
): string => {
  if (remainingPasses <= 0) {
    return value;
  }

  const replaced = ROAM_REMOVABLE_FORMATTING_PATTERNS.reduce<string>(
    (accumulator, pattern) => accumulator.replace(pattern, '$1'),
    value,
  );

  if (replaced === value) {
    return value;
  }

  return stripRoamFormattingMarkupRecursively(replaced, remainingPasses - 1);
};
