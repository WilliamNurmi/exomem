export interface TextNormalizationResult {
  readonly rawText: string;
  readonly normalizedText: string;
  readonly normalizationSteps: readonly string[];
}

export const normalizeText = (rawText: string): TextNormalizationResult => {
  const trimmedText = rawText.trim();
  const whitespaceCollapsedText = collapseWhitespace(trimmedText);
  const mojibakeRepairedText = repairMojibake(whitespaceCollapsedText);
  const unicodeNormalizedText = mojibakeRepairedText.normalize('NFC');
  const normalizationSteps = collectNormalizationSteps({
    rawText,
    trimmedText,
    whitespaceCollapsedText,
    mojibakeRepairedText,
    unicodeNormalizedText,
  });

  return {
    rawText,
    normalizedText: unicodeNormalizedText,
    normalizationSteps,
  };
};

const collapseWhitespace = (value: string): string =>
  value.replace(/\s+/g, ' ').trim();

const repairMojibake = (value: string): string => {
  if (!hasMojibakeSignal(value)) {
    return value;
  }

  const candidate = Buffer.from(value, 'latin1').toString('utf8');

  return mojibakeScore(candidate) < mojibakeScore(value) ? candidate : value;
};

const hasMojibakeSignal = (value: string): boolean =>
  /Ã|Â|â|ð|\uFFFD/.test(value);

const mojibakeScore = (value: string): number =>
  Array.from(value).reduce<number>((score, character) => {
    if (character === '\uFFFD') {
      return score + 3;
    }

    if ('ÃÂâð'.includes(character)) {
      return score + 1;
    }

    return score;
  }, 0);

const collectNormalizationSteps = (input: {
  readonly rawText: string;
  readonly trimmedText: string;
  readonly whitespaceCollapsedText: string;
  readonly mojibakeRepairedText: string;
  readonly unicodeNormalizedText: string;
}): readonly string[] => {
  const steps = [
    input.rawText !== input.trimmedText ? 'trim' : undefined,
    input.trimmedText !== input.whitespaceCollapsedText
      ? 'collapse_whitespace'
      : undefined,
    input.whitespaceCollapsedText !== input.mojibakeRepairedText
      ? 'repair_mojibake'
      : undefined,
    input.mojibakeRepairedText !== input.unicodeNormalizedText
      ? 'unicode_nfc'
      : undefined,
  ].filter((step): step is string => step !== undefined);

  return steps;
};
