import { TextUnit } from '../types';

export interface HierarchicalBlockInput {
  readonly blockKey: string;
  readonly sourceRecordVersionId: string;
  readonly blockIndex: number;
  readonly pageTitle: string;
  readonly ancestorPath: readonly string[];
  readonly text: string;
}

export const buildHierarchicalBlockTextUnits = (
  blocks: readonly HierarchicalBlockInput[],
): readonly TextUnit[] =>
  blocks
    .slice()
    .sort((left, right) => left.blockIndex - right.blockIndex)
    .filter((block) => block.text.trim().length > 0)
    .reduce<{
      readonly units: readonly TextUnit[];
      readonly nextCharStart: number;
    }>(
      (accumulator, block, unitIndex) => {
        const renderedText = renderHierarchicalBlock(block);
        const charStart = accumulator.nextCharStart;
        const charEnd = charStart + renderedText.length;

        return {
          units: [
            ...accumulator.units,
            {
              unitKey: block.blockKey,
              unitIndex,
              sourceRecordVersionId: block.sourceRecordVersionId,
              text: renderedText,
              charStart,
              charEnd,
              metadata: {
                page_title: block.pageTitle,
                ancestor_path: block.ancestorPath,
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
    )
    .units;

const renderHierarchicalBlock = (
  block: HierarchicalBlockInput,
): string => {
  const pathPrefix = [block.pageTitle, ...block.ancestorPath]
    .filter((segment) => segment.trim().length > 0)
    .join(' > ');

  if (pathPrefix.length === 0) {
    return block.text;
  }

  return `${pathPrefix}: ${block.text}`;
};
