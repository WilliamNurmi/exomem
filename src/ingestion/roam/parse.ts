import { normalizeText } from '../shared/text-normalization';

import { isReferenceOnlyRoamText, parseRoamSyntaxOccurrences } from './syntax';
import {
  ParsedRoamBlock,
  ParsedRoamPage,
  RoamBlockNodeRaw,
  RoamPageNodeRaw,
  RoamParseResult,
  RoamValidationWarning,
} from './types';

export const parseRoamGraph = (
  pages: readonly RoamPageNodeRaw[],
  options: {
    readonly pageLimit?: number;
    readonly blockLimit?: number;
  },
): RoamParseResult => {
  const selectedPages =
    options.pageLimit === undefined ? pages : pages.slice(0, options.pageLimit);

  const parsed = selectedPages.reduce<{
    readonly pages: readonly ParsedRoamPage[];
    readonly blocks: readonly ParsedRoamBlock[];
    readonly warnings: readonly RoamValidationWarning[];
    readonly nextOutlineIndex: number;
    readonly remainingBlockBudget: number | undefined;
  }>(
    (accumulator, pageRaw) => {
      const pageNormalization = normalizeText(pageRaw.title);
      const topLevelBlockUids = (pageRaw.children ?? []).map((block) => block.uid);
      const pageWarnings = [
        ...(pageRaw['create-time'] === undefined
          ? [
              {
                code: 'page_missing_create_time',
                message: `Page uid=${pageRaw.uid} is missing create-time.`,
                context: {
                  pageUid: pageRaw.uid,
                },
              } as RoamValidationWarning,
            ]
          : []),
      ];
      const parsedPage: ParsedRoamPage = {
        uid: pageRaw.uid,
        titleRaw: pageRaw.title,
        titleNormalized: pageNormalization.normalizedText,
        normalizationSteps: pageNormalization.normalizationSteps,
        occurredAt: toOccurredAt(pageRaw['edit-time']),
        editTimeMs: pageRaw['edit-time'],
        createTimeMs: pageRaw['create-time'],
        topLevelBlockUids,
        rawMetadata: {
          ':log/id': pageRaw[':log/id'] ?? null,
          ':children/view-type': pageRaw[':children/view-type'] ?? null,
          ':edit/user': pageRaw[':edit/user'] ?? null,
          ':create/user': pageRaw[':create/user'] ?? null,
        },
      };

      const parsedBlocks =
        accumulator.remainingBlockBudget === 0
          ? {
              blocks: [],
              warnings: [],
              nextOutlineIndex: accumulator.nextOutlineIndex,
              remainingBlockBudget: 0,
            }
          : parseBlockChildren({
              blocks: pageRaw.children ?? [],
              pageUid: pageRaw.uid,
              parentUid: pageRaw.uid,
              parentType: 'page',
              outlineIndexStart: accumulator.nextOutlineIndex,
              remainingBlockBudget: accumulator.remainingBlockBudget,
            });

      return {
        pages: [...accumulator.pages, parsedPage],
        blocks: [...accumulator.blocks, ...parsedBlocks.blocks],
        warnings: [
          ...accumulator.warnings,
          ...pageWarnings,
          ...parsedBlocks.warnings,
          ...collectPageEmbedVariantWarnings(parsedBlocks.blocks),
        ],
        nextOutlineIndex: parsedBlocks.nextOutlineIndex,
        remainingBlockBudget: parsedBlocks.remainingBlockBudget,
      };
    },
    {
      pages: [],
      blocks: [],
      warnings: [],
      nextOutlineIndex: 0,
      remainingBlockBudget: options.blockLimit,
    },
  );

  if (options.blockLimit === undefined) {
    return {
      pages: parsed.pages,
      blocks: parsed.blocks,
      warnings: parsed.warnings,
    };
  }

  return applyBlockLimit({
    pages: parsed.pages,
    blocks: parsed.blocks,
    warnings: parsed.warnings,
    blockLimit: options.blockLimit,
  });
};

const parseBlockChildren = (input: {
  readonly blocks: readonly RoamBlockNodeRaw[];
  readonly pageUid: string;
  readonly parentUid: string;
  readonly parentType: 'page' | 'block';
  readonly outlineIndexStart: number;
  readonly remainingBlockBudget: number | undefined;
}): {
  readonly blocks: readonly ParsedRoamBlock[];
  readonly warnings: readonly RoamValidationWarning[];
  readonly nextOutlineIndex: number;
  readonly remainingBlockBudget: number | undefined;
} =>
  input.blocks.reduce<{
    readonly blocks: readonly ParsedRoamBlock[];
    readonly warnings: readonly RoamValidationWarning[];
    readonly nextOutlineIndex: number;
    readonly remainingBlockBudget: number | undefined;
  }>(
    (accumulator, blockRaw, siblingIndex) => {
      if (
        accumulator.remainingBlockBudget !== undefined &&
        accumulator.remainingBlockBudget <= 0
      ) {
        return accumulator;
      }

      const syntaxOccurrences = parseRoamSyntaxOccurrences(blockRaw.string);
      const textNormalization = normalizeText(blockRaw.string);
      const refsUids = extractRefUids(blockRaw);
      const blockWarnings = [
        ...(blockRaw['create-time'] === undefined
          ? [
              {
                code: 'block_missing_create_time',
                message: `Block uid=${blockRaw.uid} is missing create-time.`,
                context: {
                  blockUid: blockRaw.uid,
                },
              } as RoamValidationWarning,
            ]
          : []),
      ];

      const parsedBlock: ParsedRoamBlock = {
        uid: blockRaw.uid,
        pageUid: input.pageUid,
        parentUid: input.parentUid,
        parentType: input.parentType,
        siblingIndex,
        outlineIndex: accumulator.nextOutlineIndex,
        childBlockUids: (blockRaw.children ?? []).map((child) => child.uid),
        textRaw: blockRaw.string,
        textNormalized: textNormalization.normalizedText,
        normalizationSteps: textNormalization.normalizationSteps,
        isReferenceOnlyText: isReferenceOnlyRoamText(
          blockRaw.string,
          syntaxOccurrences,
        ),
        occurredAt: toOccurredAt(blockRaw['edit-time']),
        editTimeMs: blockRaw['edit-time'],
        createTimeMs: blockRaw['create-time'],
        refsUids,
        syntaxOccurrences,
        rawMetadata: {
          ':children/view-type': blockRaw[':children/view-type'] ?? null,
          heading: blockRaw.heading ?? null,
          props: blockRaw.props ?? null,
          ':block/props': blockRaw[':block/props'] ?? null,
          refs: blockRaw.refs ?? [],
          ':block/refs': blockRaw[':block/refs'] ?? [],
          ':edit/user': blockRaw[':edit/user'] ?? null,
          ':create/user': blockRaw[':create/user'] ?? null,
        },
      };

      const parsedChildren = parseBlockChildren({
        blocks: blockRaw.children ?? [],
        pageUid: input.pageUid,
        parentUid: blockRaw.uid,
        parentType: 'block',
        outlineIndexStart: accumulator.nextOutlineIndex + 1,
        remainingBlockBudget: consumeBlockBudget(accumulator.remainingBlockBudget),
      });

      return {
        blocks: [...accumulator.blocks, parsedBlock, ...parsedChildren.blocks],
        warnings: [
          ...accumulator.warnings,
          ...blockWarnings,
          ...parsedChildren.warnings,
        ],
        nextOutlineIndex: parsedChildren.nextOutlineIndex,
        remainingBlockBudget: parsedChildren.remainingBlockBudget,
      };
    },
    {
      blocks: [],
      warnings: [],
      nextOutlineIndex: input.outlineIndexStart,
      remainingBlockBudget: input.remainingBlockBudget,
    },
  );

const consumeBlockBudget = (
  remainingBlockBudget: number | undefined,
): number | undefined =>
  remainingBlockBudget === undefined
    ? undefined
    : Math.max(remainingBlockBudget - 1, 0);

const collectPageEmbedVariantWarnings = (
  blocks: readonly ParsedRoamBlock[],
): readonly RoamValidationWarning[] =>
  blocks.flatMap((block) =>
    block.syntaxOccurrences
      .filter((occurrence) => occurrence.kind === 'page_embed_variant')
      .map((occurrence) => ({
        code: 'page_embed_variant',
        message: `Block uid=${block.uid} contains non-canonical page embed payload; falling back to page-reference semantics.`,
        context: {
          blockUid: block.uid,
          rawText: occurrence.rawText,
          pageTitle: occurrence.pageTitle,
        },
      })),
  );

const applyBlockLimit = (input: {
  readonly pages: readonly ParsedRoamPage[];
  readonly blocks: readonly ParsedRoamBlock[];
  readonly warnings: readonly RoamValidationWarning[];
  readonly blockLimit: number;
}): RoamParseResult => {
  const selectedBlocks = input.blocks
    .slice()
    .sort((left, right) => left.outlineIndex - right.outlineIndex)
    .slice(0, input.blockLimit);
  const selectedUidSet = new Set(selectedBlocks.map((block) => block.uid));
  const limitedBlocks = selectedBlocks.map((block) => ({
    ...block,
    childBlockUids: block.childBlockUids.filter((childUid) =>
      selectedUidSet.has(childUid),
    ),
  }));
  const limitedPages = input.pages.map((page) => ({
    ...page,
    topLevelBlockUids: page.topLevelBlockUids.filter((uid) => selectedUidSet.has(uid)),
  }));

  return {
    pages: limitedPages,
    blocks: limitedBlocks,
    warnings: [
      ...input.warnings,
      {
        code: 'block_limit_applied',
        message: `Applied block limit ${input.blockLimit}; retained ${limitedBlocks.length} blocks.`,
        context: {
          blockLimit: input.blockLimit,
          retainedBlocks: limitedBlocks.length,
        },
      },
    ],
  };
};

const extractRefUids = (block: RoamBlockNodeRaw): readonly string[] => {
  const refs = (block.refs ?? [])
    .map((ref) => ref.uid)
    .filter((uid): uid is string => typeof uid === 'string' && uid.length > 0);
  const blockRefs = (block[':block/refs'] ?? [])
    .map((ref) => ref[':block/uid'])
    .filter((uid): uid is string => typeof uid === 'string' && uid.length > 0);

  return [...refs, ...blockRefs].reduce<readonly string[]>(
    (accumulator, uid) =>
      accumulator.includes(uid) ? accumulator : [...accumulator, uid],
    [],
  );
};

const toOccurredAt = (editTimeMs: number): Date => new Date(editTimeMs);
