import { normalizeText } from '../shared/text-normalization';

import { normalizeRoamRenderedText } from './rendering-text';
import {
  ParsedRoamBlock,
  ParsedRoamPage,
  RoamBlockViewDraft,
  RoamPageOutlineDraft,
  RoamPageOutlineLineDraft,
  RoamPageSectionDraft,
  RoamPageSectionLineDraft,
  RoamRenderConstraints,
  RoamRenderedViews,
  RoamValidationWarning,
} from './types';

interface RenderState {
  mutatingExpandedNodeCount: number;
  readonly warnings: RoamValidationWarning[];
}

interface RenderIndexes {
  readonly blockByUid: Readonly<Record<string, ParsedRoamBlock | undefined>>;
  readonly pageByUid: Readonly<Record<string, ParsedRoamPage | undefined>>;
  readonly pageUidByNormalizedTitle: Readonly<Record<string, string | undefined>>;
}

export const renderRoamViews = (input: {
  readonly pages: readonly ParsedRoamPage[];
  readonly blocks: readonly ParsedRoamBlock[];
  readonly constraints: RoamRenderConstraints;
  readonly forceRenderAllBlocks: boolean;
  readonly includeBlockRenderedViews?: boolean;
  readonly includePageRenderedSections?: boolean;
  readonly includePageOutlineRendered?: boolean;
}): RoamRenderedViews => {
  const includeBlockRenderedViews = input.includeBlockRenderedViews ?? true;
  const includePageRenderedSections = input.includePageRenderedSections ?? true;
  const includePageOutlineRendered = input.includePageOutlineRendered ?? true;
  const indexes = buildRenderIndexes(input.pages, input.blocks);
  const warnings: RoamValidationWarning[] = [];
  const renderedTextByBlockUid =
    includeBlockRenderedViews ||
    includePageRenderedSections ||
    includePageOutlineRendered
      ? buildRenderedTextByBlockUid({
          blocks: input.blocks,
          indexes,
          warnings,
          constraints: input.constraints,
        })
      : {};
  const blockViews = includeBlockRenderedViews
    ? buildBlockViews({
        blocks: input.blocks,
        renderedTextByBlockUid,
        forceRenderAllBlocks: input.forceRenderAllBlocks,
      })
    : [];
  const pageSections = includePageRenderedSections
    ? buildPageSections({
        pages: input.pages,
        blockByUid: indexes.blockByUid,
        renderedTextByBlockUid,
      })
    : [];
  const pageOutlines = includePageOutlineRendered
    ? buildPageOutlines({
        pages: input.pages,
        blockByUid: indexes.blockByUid,
        renderedTextByBlockUid,
      })
    : [];

  return {
    blockViews,
    pageSections,
    pageOutlines,
    warnings: uniqueWarnings(warnings),
  };
};

const buildRenderIndexes = (
  pages: readonly ParsedRoamPage[],
  blocks: readonly ParsedRoamBlock[],
): RenderIndexes => ({
  blockByUid: blocks.reduce<Readonly<Record<string, ParsedRoamBlock | undefined>>>(
    (accumulator, block) => ({
      ...accumulator,
      [block.uid]: block,
    }),
    {},
  ),
  pageByUid: pages.reduce<Readonly<Record<string, ParsedRoamPage | undefined>>>(
    (accumulator, page) => ({
      ...accumulator,
      [page.uid]: page,
    }),
    {},
  ),
  pageUidByNormalizedTitle: pages.reduce<
    Readonly<Record<string, string | undefined>>
  >(
    (accumulator, page) => ({
      ...accumulator,
      [page.titleNormalized]: page.uid,
    }),
    {},
  ),
});

const buildRenderedTextByBlockUid = (input: {
  readonly blocks: readonly ParsedRoamBlock[];
  readonly indexes: RenderIndexes;
  readonly warnings: RoamValidationWarning[];
  readonly constraints: RoamRenderConstraints;
}): Readonly<Record<string, string>> =>
  input.blocks
    .slice()
    .sort((left, right) => left.outlineIndex - right.outlineIndex)
    .reduce<Readonly<Record<string, string>>>((accumulator, block) => {
      const state: RenderState = {
        mutatingExpandedNodeCount: 0,
        warnings: input.warnings,
      };

      return {
        ...accumulator,
        [block.uid]: renderBlockInlineText({
          blockUid: block.uid,
          depth: 0,
          visitedEmbedPath: new Set([block.uid]),
          blockByUid: input.indexes.blockByUid,
          pageByUid: input.indexes.pageByUid,
          pageUidByNormalizedTitle: input.indexes.pageUidByNormalizedTitle,
          state,
          constraints: input.constraints,
        }),
      };
    }, {});

const buildBlockViews = (input: {
  readonly blocks: readonly ParsedRoamBlock[];
  readonly renderedTextByBlockUid: Readonly<Record<string, string>>;
  readonly forceRenderAllBlocks: boolean;
}): readonly RoamBlockViewDraft[] =>
  input.blocks
    .slice()
    .sort((left, right) => left.outlineIndex - right.outlineIndex)
    .map((block) => {
      const canonicalText = block.textNormalized;
      const renderedText = input.renderedTextByBlockUid[block.uid] ?? canonicalText;

      return {
        blockUid: block.uid,
        canonicalText,
        renderedText,
        shouldPersistRendered:
          input.forceRenderAllBlocks ||
          block.isReferenceOnlyText ||
          canonicalText !== renderedText,
        metadata: {
          reference_only: block.isReferenceOnlyText,
          rendered_differs: canonicalText !== renderedText,
        },
      };
    });

const buildPageSections = (input: {
  readonly pages: readonly ParsedRoamPage[];
  readonly blockByUid: Readonly<Record<string, ParsedRoamBlock | undefined>>;
  readonly renderedTextByBlockUid: Readonly<Record<string, string>>;
}): readonly RoamPageSectionDraft[] =>
  input.pages.flatMap((page): readonly RoamPageSectionDraft[] => {
    const topLevelBlockUids = page.topLevelBlockUids;

    if (topLevelBlockUids.length === 0) {
      const lines: readonly RoamPageSectionLineDraft[] = [
        {
          lineKey: `${page.uid}:empty_page:line:0`,
          lineIndex: 0,
          depth: 0,
          sourceBlockUid: undefined,
          text: page.titleNormalized,
          metadata: {
            empty_page: true,
          },
        },
      ];

      return [
        {
          pageUid: page.uid,
          sectionKey: `${page.uid}:empty_page`,
          sectionIndex: 0,
          rootBlockUid: undefined,
          text: lines.map((line) => line.text).join('\n'),
          lines,
          metadata: {
            empty_page: true,
          },
        },
      ];
    }

    return topLevelBlockUids.map((topLevelBlockUid, sectionIndex) => {
      const sectionKey = `${page.uid}:section:${sectionIndex}`;
      const lines = renderPageSectionLineEntries({
        rootBlockUid: topLevelBlockUid,
        blockByUid: input.blockByUid,
        renderedTextByBlockUid: input.renderedTextByBlockUid,
        depth: 0,
      }).map((entry, lineIndex) => ({
        lineKey: `${sectionKey}:line:${lineIndex}`,
        lineIndex,
        depth: entry.depth,
        sourceBlockUid: entry.sourceBlockUid,
        text: entry.text,
        metadata: entry.metadata,
      }));

      return {
        pageUid: page.uid,
        sectionKey,
        sectionIndex,
        rootBlockUid: topLevelBlockUid,
        text: lines.map((line) => line.text).join('\n'),
        lines,
        metadata: {
          source_block_uid: topLevelBlockUid,
          line_count: lines.length,
        },
      };
    });
  });

const buildPageOutlines = (input: {
  readonly pages: readonly ParsedRoamPage[];
  readonly blockByUid: Readonly<Record<string, ParsedRoamBlock | undefined>>;
  readonly renderedTextByBlockUid: Readonly<Record<string, string>>;
}): readonly RoamPageOutlineDraft[] =>
  input.pages.map((page): RoamPageOutlineDraft => {
    const titleLine: RoamPageOutlineLineDraft = {
      lineKey: `${page.uid}:outline:line:0`,
      lineIndex: 0,
      depth: 0,
      sourceBlockUid: undefined,
      text: page.titleNormalized,
      metadata: {
        line_kind: 'page_title',
      },
    };
    const topLevelLines = page.topLevelBlockUids.reduce<
      readonly RoamPageOutlineLineDraft[]
    >((accumulator, topLevelBlockUid, topLevelIndex) => {
      const block = input.blockByUid[topLevelBlockUid];

      if (block === undefined) {
        return accumulator;
      }

      const lineIndex = accumulator.length + 1;

      return [
        ...accumulator,
        {
          lineKey: `${page.uid}:outline:line:${lineIndex}`,
          lineIndex,
          depth: 1,
          sourceBlockUid: topLevelBlockUid,
          text: `- ${input.renderedTextByBlockUid[topLevelBlockUid] ?? block.textNormalized}`,
          metadata: {
            line_kind: 'top_level_block',
            source_block_uid: topLevelBlockUid,
            top_level_index: topLevelIndex,
          },
        },
      ];
    }, []);
    const lines = [titleLine, ...topLevelLines];

    return {
      pageUid: page.uid,
      outlineKey: `${page.uid}:outline`,
      text: lines.map((line) => line.text).join('\n'),
      lines,
      metadata: {
        top_level_block_count: topLevelLines.length,
        line_count: lines.length,
      },
    };
  });

const renderBlockInlineText = (input: {
  readonly blockUid: string;
  readonly depth: number;
  readonly visitedEmbedPath: ReadonlySet<string>;
  readonly blockByUid: Readonly<Record<string, ParsedRoamBlock | undefined>>;
  readonly pageByUid: Readonly<Record<string, ParsedRoamPage | undefined>>;
  readonly pageUidByNormalizedTitle: Readonly<Record<string, string | undefined>>;
  readonly state: RenderState;
  readonly constraints: RoamRenderConstraints;
}): string => {
  const block = input.blockByUid[input.blockUid];

  if (block === undefined) {
    return '';
  }

  const expanded = block.syntaxOccurrences.reduce<
    {
      readonly fragments: readonly string[];
      readonly cursor: number;
    }
  >(
    (accumulator, occurrence) => {
      const leadingText = block.textRaw.slice(accumulator.cursor, occurrence.start);
      const replacement = resolveInlineReplacement({
        occurrence,
        block,
        depth: input.depth,
        visitedEmbedPath: input.visitedEmbedPath,
        blockByUid: input.blockByUid,
        pageByUid: input.pageByUid,
        pageUidByNormalizedTitle: input.pageUidByNormalizedTitle,
        state: input.state,
        constraints: input.constraints,
      });

      return {
        fragments: [...accumulator.fragments, leadingText, replacement],
        cursor: occurrence.end,
      };
    },
    {
      fragments: [],
      cursor: 0,
    },
  );
  const trailingText = block.textRaw.slice(expanded.cursor);
  const normalized = normalizeRoamRenderedText(
    [...expanded.fragments, trailingText].join(''),
  );

  return applyOutputCharCap({
    value: normalized,
    maxOutputChars: input.constraints.maxOutputChars,
    warnings: input.state.warnings,
    context: {
      scope: 'block_inline',
      block_uid: input.blockUid,
    },
  });
};

const resolveInlineReplacement = (input: {
  readonly occurrence: ParsedRoamBlock['syntaxOccurrences'][number];
  readonly block: ParsedRoamBlock;
  readonly depth: number;
  readonly visitedEmbedPath: ReadonlySet<string>;
  readonly blockByUid: Readonly<Record<string, ParsedRoamBlock | undefined>>;
  readonly pageByUid: Readonly<Record<string, ParsedRoamPage | undefined>>;
  readonly pageUidByNormalizedTitle: Readonly<Record<string, string | undefined>>;
  readonly state: RenderState;
  readonly constraints: RoamRenderConstraints;
}): string => {
  switch (input.occurrence.kind) {
    case 'block_ref':
    case 'block_alias': {
      const targetUid = input.occurrence.blockUid;

      if (targetUid === undefined) {
        return input.occurrence.rawText;
      }

      const targetBlock = input.blockByUid[targetUid];

      if (targetBlock === undefined) {
        input.state.warnings.push({
          code: 'render_missing_block_reference',
          message: `Block uid=${input.block.uid} references unknown block uid=${targetUid}.`,
          context: {
            fromBlockUid: input.block.uid,
            targetUid,
          },
        });

        return input.occurrence.rawText;
      }

      const targetText = targetBlock.textNormalized;

      if (input.occurrence.kind === 'block_alias' && input.occurrence.aliasText) {
        return `${input.occurrence.aliasText} (${targetText})`;
      }

      return targetText;
    }
    case 'block_embed': {
      const targetUid = input.occurrence.blockUid;

      if (targetUid === undefined) {
        return input.occurrence.rawText;
      }

      return renderEmbeddedBlockSubtree({
        targetUid,
        depth: input.depth + 1,
        visitedEmbedPath: input.visitedEmbedPath,
        blockByUid: input.blockByUid,
        pageByUid: input.pageByUid,
        pageUidByNormalizedTitle: input.pageUidByNormalizedTitle,
        state: input.state,
        constraints: input.constraints,
      });
    }
    case 'page_alias': {
      const pageTitle = resolvePageTitle(input.occurrence.pageTitle, {
        pageByUid: input.pageByUid,
        pageUidByNormalizedTitle: input.pageUidByNormalizedTitle,
      });

      return input.occurrence.aliasText
        ? `${input.occurrence.aliasText} (${pageTitle})`
        : pageTitle;
    }
    case 'page_ref':
    case 'tag_ref':
    case 'page_embed':
    case 'page_embed_variant':
      return resolvePageTitle(input.occurrence.pageTitle, {
        pageByUid: input.pageByUid,
        pageUidByNormalizedTitle: input.pageUidByNormalizedTitle,
      });
    default:
      return input.occurrence.rawText;
  }
};

const renderEmbeddedBlockSubtree = (input: {
  readonly targetUid: string;
  readonly depth: number;
  readonly visitedEmbedPath: ReadonlySet<string>;
  readonly blockByUid: Readonly<Record<string, ParsedRoamBlock | undefined>>;
  readonly pageByUid: Readonly<Record<string, ParsedRoamPage | undefined>>;
  readonly pageUidByNormalizedTitle: Readonly<Record<string, string | undefined>>;
  readonly state: RenderState;
  readonly constraints: RoamRenderConstraints;
}): string => {
  if (input.depth > input.constraints.maxEmbedDepth) {
    input.state.warnings.push({
      code: 'render_embed_depth_limit',
      message: `Embed depth limit reached at block uid=${input.targetUid}.`,
      context: {
        targetUid: input.targetUid,
        depth: input.depth,
        maxEmbedDepth: input.constraints.maxEmbedDepth,
      },
    });

    return `[embed_depth_limit:${input.targetUid}]`;
  }

  if (input.visitedEmbedPath.has(input.targetUid)) {
    input.state.warnings.push({
      code: 'render_embed_cycle',
      message: `Embed cycle detected at block uid=${input.targetUid}.`,
      context: {
        targetUid: input.targetUid,
      },
    });

    return `[embed_cycle:${input.targetUid}]`;
  }

  if (input.state.mutatingExpandedNodeCount >= input.constraints.maxExpandedNodes) {
    input.state.warnings.push({
      code: 'render_embed_node_cap',
      message: `Embed node expansion cap reached at block uid=${input.targetUid}.`,
      context: {
        targetUid: input.targetUid,
        maxExpandedNodes: input.constraints.maxExpandedNodes,
      },
    });

    return '[embed_node_cap]';
  }

  const targetBlock = input.blockByUid[input.targetUid];

  if (targetBlock === undefined) {
    input.state.warnings.push({
      code: 'render_missing_embed_target',
      message: `Embed target block uid=${input.targetUid} not found.`,
      context: {
        targetUid: input.targetUid,
      },
    });

    return `[missing_block:${input.targetUid}]`;
  }

  input.state.mutatingExpandedNodeCount += 1;

  const nextVisited = new Set([...input.visitedEmbedPath, input.targetUid]);
  const rootText = renderBlockInlineText({
    blockUid: input.targetUid,
    depth: input.depth,
    visitedEmbedPath: nextVisited,
    blockByUid: input.blockByUid,
    pageByUid: input.pageByUid,
    pageUidByNormalizedTitle: input.pageUidByNormalizedTitle,
    state: input.state,
    constraints: input.constraints,
  });
  const childText = targetBlock.childBlockUids
    .map((childUid) =>
      renderEmbeddedBlockSubtree({
        targetUid: childUid,
        depth: input.depth + 1,
        visitedEmbedPath: nextVisited,
        blockByUid: input.blockByUid,
        pageByUid: input.pageByUid,
        pageUidByNormalizedTitle: input.pageUidByNormalizedTitle,
        state: input.state,
        constraints: input.constraints,
      }),
    )
    .filter((value) => value.trim().length > 0)
    .join(' ');

  return applyOutputCharCap({
    value: [rootText, childText].filter((value) => value.trim().length > 0).join(' '),
    maxOutputChars: input.constraints.maxOutputChars,
    warnings: input.state.warnings,
    context: {
      scope: 'embedded_block_subtree',
      block_uid: input.targetUid,
    },
  });
};

const renderPageSectionLineEntries = (input: {
  readonly rootBlockUid: string;
  readonly blockByUid: Readonly<Record<string, ParsedRoamBlock | undefined>>;
  readonly renderedTextByBlockUid: Readonly<Record<string, string>>;
  readonly depth: number;
}): readonly {
  readonly sourceBlockUid?: string;
  readonly depth: number;
  readonly text: string;
  readonly metadata: Record<string, unknown>;
}[] => {
  const block = input.blockByUid[input.rootBlockUid];

  if (block === undefined) {
    return [];
  }

  const prefix = `${'  '.repeat(input.depth)}- `;
  const line = `${prefix}${input.renderedTextByBlockUid[input.rootBlockUid] ?? block.textNormalized}`;
  const childLines = block.childBlockUids.flatMap((childUid) =>
    renderPageSectionLineEntries({
      rootBlockUid: childUid,
      blockByUid: input.blockByUid,
      renderedTextByBlockUid: input.renderedTextByBlockUid,
      depth: input.depth + 1,
    }),
  );

  return [
    {
      sourceBlockUid: block.uid,
      depth: input.depth,
      text: line,
      metadata: {
        source_block_uid: block.uid,
        depth: input.depth,
      },
    },
    ...childLines,
  ];
};

const applyOutputCharCap = (input: {
  readonly value: string;
  readonly maxOutputChars: number;
  readonly warnings: RoamValidationWarning[];
  readonly context: Record<string, unknown>;
}): string => {
  if (input.value.length <= input.maxOutputChars) {
    return input.value;
  }

  input.warnings.push({
    code: 'render_output_char_cap',
    message: `Rendered output exceeded maxOutputChars=${input.maxOutputChars} and was safety-capped.`,
    context: {
      ...input.context,
      output_length: input.value.length,
      max_output_chars: input.maxOutputChars,
    },
  });

  return input.value.slice(0, input.maxOutputChars);
};

const resolvePageTitle = (
  pageTitle: string | undefined,
  context: {
    readonly pageByUid: Readonly<Record<string, ParsedRoamPage | undefined>>;
    readonly pageUidByNormalizedTitle: Readonly<Record<string, string | undefined>>;
  },
): string => {
  if (pageTitle === undefined) {
    return '';
  }

  const normalizedPageTitle = normalizeText(pageTitle).normalizedText;
  const resolvedPageUid = context.pageUidByNormalizedTitle[normalizedPageTitle];

  if (resolvedPageUid === undefined) {
    return normalizedPageTitle;
  }

  return context.pageByUid[resolvedPageUid]?.titleNormalized ?? normalizedPageTitle;
};

const uniqueWarnings = (
  warnings: readonly RoamValidationWarning[],
): readonly RoamValidationWarning[] => {
  const seen = new Set<string>();

  return warnings.filter((warning) => {
    const key = `${warning.code}:${JSON.stringify(warning.context ?? {})}`;

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);

    return true;
  });
};
