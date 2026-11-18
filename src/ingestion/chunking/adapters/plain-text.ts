import { TextUnit } from '../types';

export interface PlainTextAdapterInput {
  readonly sourceRecordVersionId: string;
  readonly sourceDocumentKey: string;
  readonly text: string;
}

export const buildPlainTextUnits = (
  input: PlainTextAdapterInput,
): readonly TextUnit[] => {
  const blocks = splitIntoTextBlocks(input.text);

  return blocks.reduce<{
    readonly units: readonly TextUnit[];
    readonly nextCharStart: number;
  }>(
    (accumulator, blockText, unitIndex) => {
      const charStart = accumulator.nextCharStart;
      const charEnd = charStart + blockText.length;

      return {
        units: [
          ...accumulator.units,
          {
            unitKey: `${input.sourceDocumentKey}:block:${unitIndex}`,
            unitIndex,
            sourceRecordVersionId: input.sourceRecordVersionId,
            text: blockText,
            charStart,
            charEnd,
            metadata: {
              source_document_key: input.sourceDocumentKey,
            },
          },
        ],
        nextCharStart: charEnd + 1,
      };
    },
    {
      units: [],
      nextCharStart: 0,
    },
  ).units;
};

const splitIntoTextBlocks = (text: string): readonly string[] =>
  text
    .split(/\n{2,}/u)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
