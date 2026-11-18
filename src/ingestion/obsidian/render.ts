import { basename } from 'node:path';

import {
  ObsidianBlockAnchor,
  ObsidianDerivedGraph,
  ObsidianPageOutlineDraft,
  ObsidianPageOutlineLineDraft,
  ObsidianPageSectionDraft,
  ObsidianPageSectionLineDraft,
  ObsidianRenderConstraints,
  ObsidianRenderedViews,
  ParsedObsidianNote,
  ResolvedObsidianLinkOccurrence,
} from './types';
import { removeBlockAnchorSyntax, stripObsidianComments } from './parse';

interface RenderContext {
  readonly noteBySourcePath: Readonly<Record<string, ParsedObsidianNote | undefined>>;
  readonly noteByExternalId: Readonly<Record<string, ParsedObsidianNote | undefined>>;
  readonly blockByExternalId: Readonly<Record<string, ObsidianBlockAnchor | undefined>>;
  readonly resolvedLinksBySourcePath: Readonly<
    Record<string, readonly ResolvedObsidianLinkOccurrence[] | undefined>
  >;
  readonly constraints: ObsidianRenderConstraints;
}

interface RenderedLine {
  readonly lineNumber: number;
  readonly text: string;
  readonly depth: number;
  readonly sourceBlockExternalId?: string;
  readonly headingPath: readonly string[];
}

interface RenderExpansionState {
  readonly pathNodeKeys: readonly string[];
  readonly expandedNodeCount: number;
}

interface RenderTextResult {
  readonly text: string;
  readonly expansionState: RenderExpansionState;
}

export const renderObsidianViews = (input: {
  readonly notes: readonly ParsedObsidianNote[];
  readonly derivedGraph: ObsidianDerivedGraph;
  readonly constraints: ObsidianRenderConstraints;
  readonly includeBlockRenderedViews: boolean;
  readonly includePageRenderedSections: boolean;
  readonly includePageOutlineRendered: boolean;
}): ObsidianRenderedViews => {
  const context = buildRenderContext({
    notes: input.notes,
    resolvedLinks: input.derivedGraph.resolvedLinks,
    constraints: input.constraints,
  });
  const pageRenderedLinesByExternalId = input.notes.reduce<
    Readonly<Record<string, readonly RenderedLine[] | undefined>>
  >(
    (accumulator, note) => ({
      ...accumulator,
      [note.externalId]: renderNoteLines(note, context),
    }),
    {}
  );
  const pageSections = input.includePageRenderedSections
    ? input.notes.flatMap((note) =>
        buildPageSections(note, pageRenderedLinesByExternalId[note.externalId] ?? [])
      )
    : [];
  const pageOutlines = input.includePageOutlineRendered
    ? input.notes.map((note) =>
        buildPageOutline(note, pageRenderedLinesByExternalId[note.externalId] ?? [])
      )
    : [];
  const blockViews = input.includeBlockRenderedViews
    ? input.notes.flatMap((note) =>
        note.blocks.map((block) => ({
          blockExternalId: block.externalId,
          canonicalText: block.text,
          renderedText: renderBlockText(block, context),
          shouldPersistRendered: true,
          metadata: {
            source_path: note.sourcePath,
            anchor_id: block.anchorId,
            heading_path: block.headingPath,
            line_start: block.lineStart,
            line_end: block.lineEnd,
          },
        }))
      )
    : [];

  return {
    blockViews,
    pageSections,
    pageOutlines,
    warnings: [],
  };
};

const buildRenderContext = (input: {
  readonly notes: readonly ParsedObsidianNote[];
  readonly resolvedLinks: readonly ResolvedObsidianLinkOccurrence[];
  readonly constraints: ObsidianRenderConstraints;
}): RenderContext => {
  const noteBySourcePath = input.notes.reduce<
    Readonly<Record<string, ParsedObsidianNote | undefined>>
  >(
    (accumulator, note) => ({
      ...accumulator,
      [note.sourcePath]: note,
    }),
    {}
  );
  const noteByExternalId = input.notes.reduce<
    Readonly<Record<string, ParsedObsidianNote | undefined>>
  >(
    (accumulator, note) => ({
      ...accumulator,
      [note.externalId]: note,
    }),
    {}
  );
  const blockByExternalId = input.notes
    .flatMap((note) => note.blocks)
    .reduce<Readonly<Record<string, ObsidianBlockAnchor | undefined>>>(
      (accumulator, block) => ({
        ...accumulator,
        [block.externalId]: block,
      }),
      {}
    );
  const resolvedLinksBySourcePath = input.resolvedLinks.reduce<
    Readonly<Record<string, readonly ResolvedObsidianLinkOccurrence[] | undefined>>
  >(
    (accumulator, link) => ({
      ...accumulator,
      [link.sourcePath]: [...(accumulator[link.sourcePath] ?? []), link],
    }),
    {}
  );

  return {
    noteBySourcePath,
    noteByExternalId,
    blockByExternalId,
    resolvedLinksBySourcePath,
    constraints: input.constraints,
  };
};

const renderNoteLines = (
  note: ParsedObsidianNote,
  context: RenderContext
): readonly RenderedLine[] => {
  const visibleBody = stripObsidianComments(note.bodyMarkdown).text;
  const lines = visibleBody.split(/\r?\n/u);
  const rendered = lines.reduce<{
    readonly lines: readonly RenderedLine[];
    readonly expansionState: RenderExpansionState;
  }>(
    (accumulator, line, index) => {
      const lineNumber = index + 1;
      const result = renderMarkdownLine({
        sourcePath: note.sourcePath,
        lineNumber,
        text: line,
        context,
        depth: 0,
        expansionState: accumulator.expansionState,
      });
      const sourceBlock = note.blocks.find(
        (block) => block.lineStart <= lineNumber && block.lineEnd >= lineNumber
      );
      const renderedLine = {
        lineNumber,
        text: result.text,
        depth: estimateRenderedDepth(line),
        sourceBlockExternalId: sourceBlock?.externalId,
        headingPath: sourceBlock?.headingPath ?? resolveHeadingPath(note, lineNumber),
      };

      return {
        lines:
          !shouldIncludeRenderedLine(result.text)
            ? accumulator.lines
            : [...accumulator.lines, renderedLine],
        expansionState: result.expansionState,
      };
    },
    {
      lines: [],
      expansionState: rootExpansionState(`page:${note.externalId}`),
    }
  );

  return rendered.lines;
};

const renderNoteText = (input: {
  readonly note: ParsedObsidianNote;
  readonly context: RenderContext;
  readonly depth: number;
  readonly expansionState: RenderExpansionState;
}): RenderTextResult => {
  const visibleBody = stripObsidianComments(input.note.bodyMarkdown).text;
  const rendered = visibleBody.split(/\r?\n/u).reduce<{
    readonly lines: readonly string[];
    readonly expansionState: RenderExpansionState;
  }>(
    (accumulator, line, index) => {
      const result = renderMarkdownLine({
        sourcePath: input.note.sourcePath,
        lineNumber: index + 1,
        text: line,
        context: input.context,
        depth: input.depth,
        expansionState: accumulator.expansionState,
      });

      return {
        lines:
          !shouldIncludeRenderedLine(result.text)
            ? accumulator.lines
            : [...accumulator.lines, result.text],
        expansionState: result.expansionState,
      };
    },
    {
      lines: [],
      expansionState: input.expansionState,
    }
  );

  return {
    text: rendered.lines.join('\n'),
    expansionState: rendered.expansionState,
  };
};

const renderBlockText = (block: ObsidianBlockAnchor, context: RenderContext): string =>
  renderBlockSourceLines({
    block,
    context,
    depth: 0,
    expansionState: rootExpansionState(`block:${block.externalId}`),
  }).text;

const renderBlockSourceLines = (input: {
  readonly block: ObsidianBlockAnchor;
  readonly context: RenderContext;
  readonly depth: number;
  readonly expansionState: RenderExpansionState;
}): RenderTextResult => {
  const rendered = input.block.sourceLines.reduce<{
    readonly lines: readonly string[];
    readonly expansionState: RenderExpansionState;
  }>(
    (accumulator, line) => {
      const result = renderMarkdownLine({
        sourcePath: input.block.pagePath,
        lineNumber: line.lineNumber,
        text: line.text,
        context: input.context,
        depth: input.depth,
        expansionState: accumulator.expansionState,
      });

      return {
        lines:
          !shouldIncludeRenderedLine(result.text)
            ? accumulator.lines
            : [...accumulator.lines, result.text],
        expansionState: result.expansionState,
      };
    },
    {
      lines: [],
      expansionState: input.expansionState,
    }
  );

  return {
    text: rendered.lines.join('\n'),
    expansionState: rendered.expansionState,
  };
};

const renderMarkdownLine = (input: {
  readonly sourcePath: string;
  readonly lineNumber: number;
  readonly text: string;
  readonly context: RenderContext;
  readonly depth: number;
  readonly expansionState: RenderExpansionState;
}): RenderTextResult => {
  if (isAccessoryOnlyLocalFileLinkLine(input.text)) {
    return {
      text: '',
      expansionState: input.expansionState,
    };
  }

  const lineLinks = (input.context.resolvedLinksBySourcePath[input.sourcePath] ?? [])
    .filter((link) => link.lineNumber === input.lineNumber)
    .slice()
    .sort((left, right) => right.startColumn - left.startColumn);
  const withoutWikiSyntax = lineLinks.reduce<RenderTextResult>(
    (accumulator, link) => {
      const replacement = renderLinkReplacement({
        link,
        context: input.context,
        depth: input.depth,
        expansionState: accumulator.expansionState,
      });

      return {
        text: `${accumulator.text.slice(0, link.startColumn)}${replacement.text}${accumulator.text.slice(link.endColumn)}`,
        expansionState: replacement.expansionState,
      };
    },
    {
      text: input.text,
      expansionState: input.expansionState,
    }
  );

  return {
    text: normalizeRenderedLine(
      removeBlockAnchorSyntax(replaceMarkdownLinksForRenderedText(withoutWikiSyntax.text))
    ),
    expansionState: withoutWikiSyntax.expansionState,
  };
};

const replaceMarkdownLinksForRenderedText = (text: string): string =>
  text.replace(/!?\[([^\]\n]+)\]\(([^)\n]+)\)/gu, (_match, label: string, href: string) =>
    isLocalFileHref(href) ? '' : label
  );

const isAccessoryOnlyLocalFileLinkLine = (text: string): boolean => {
  const markdownLinkMatches = Array.from(text.matchAll(/!?\[([^\]\n]+)\]\(([^)\n]+)\)/gu));

  if (!markdownLinkMatches.some((match) => isLocalFileHref(match[2]))) {
    return false;
  }

  const remainingText = removeBlockAnchorSyntax(
    text.replace(/!?\[\[[^\]\n]+\]\]/gu, '').replace(/!?\[([^\]\n]+)\]\(([^)\n]+)\)/gu, '')
  )
    .replace(/^(\s*)[-*+]\s+/u, '')
    .trim();

  return remainingText.length === 0;
};

const isLocalFileHref = (href: string): boolean => href.trim().toLowerCase().startsWith('file:');

const renderLinkReplacement = (input: {
  readonly link: ResolvedObsidianLinkOccurrence;
  readonly context: RenderContext;
  readonly depth: number;
  readonly expansionState: RenderExpansionState;
}): RenderTextResult => {
  if (input.link.targetKind === 'attachment') {
    return unchangedExpansionResult(
      input.link.alias ??
        `[Attachment: ${basename(input.link.targetAttachmentPath ?? input.link.targetPath)}]`,
      input.expansionState
    );
  }

  if (input.link.targetKind === 'page') {
    if (input.link.embed) {
      return renderPageEmbed(input);
    }

    const targetNote =
      input.link.targetPagePath === undefined
        ? undefined
        : input.context.noteByExternalId[input.link.targetPagePath];

    return unchangedExpansionResult(
      input.link.alias ?? targetNote?.title ?? input.link.targetPath,
      input.expansionState
    );
  }

  if (input.link.targetKind === 'block') {
    if (input.link.alias !== undefined && !input.link.embed) {
      return unchangedExpansionResult(input.link.alias, input.expansionState);
    }

    return renderBlockEmbed(input);
  }

  return unchangedExpansionResult(input.link.alias ?? input.link.targetPath, input.expansionState);
};

const renderPageEmbed = (input: {
  readonly link: ResolvedObsidianLinkOccurrence;
  readonly context: RenderContext;
  readonly depth: number;
  readonly expansionState: RenderExpansionState;
}): RenderTextResult => {
  const targetExternalId = input.link.targetPagePath;

  if (targetExternalId === undefined) {
    return unchangedExpansionResult(
      input.link.alias ?? input.link.targetPath,
      input.expansionState
    );
  }

  const nodeKey = `page:${targetExternalId}`;

  if (
    input.depth >= input.context.constraints.maxEmbedDepth ||
    input.expansionState.pathNodeKeys.includes(nodeKey) ||
    input.expansionState.expandedNodeCount >= input.context.constraints.maxExpandedNodes
  ) {
    return unchangedExpansionResult(
      input.link.alias ?? input.link.targetPath,
      input.expansionState
    );
  }

  const targetNote = input.context.noteByExternalId[targetExternalId];

  if (targetNote === undefined) {
    return unchangedExpansionResult(
      input.link.alias ?? input.link.targetPath,
      input.expansionState
    );
  }

  const nestedResult = renderNoteText({
    note: targetNote,
    context: input.context,
    depth: input.depth + 1,
    expansionState: enterExpandedNode(input.expansionState, nodeKey),
  });

  return {
    text: capRenderedText(nestedResult.text, input.context.constraints.maxOutputChars),
    expansionState: exitExpandedNode(input.expansionState, nestedResult.expansionState),
  };
};

const renderBlockEmbed = (input: {
  readonly link: ResolvedObsidianLinkOccurrence;
  readonly context: RenderContext;
  readonly depth: number;
  readonly expansionState: RenderExpansionState;
}): RenderTextResult => {
  const targetExternalId = input.link.targetBlockExternalId;

  if (targetExternalId === undefined) {
    return unchangedExpansionResult(
      input.link.alias ?? input.link.targetPath,
      input.expansionState
    );
  }

  const nodeKey = `block:${targetExternalId}`;

  if (
    input.depth >= input.context.constraints.maxEmbedDepth ||
    input.expansionState.pathNodeKeys.includes(nodeKey) ||
    input.expansionState.expandedNodeCount >= input.context.constraints.maxExpandedNodes
  ) {
    return unchangedExpansionResult(
      input.link.alias ?? input.link.targetPath,
      input.expansionState
    );
  }

  const targetBlock = input.context.blockByExternalId[targetExternalId];

  if (targetBlock === undefined) {
    return unchangedExpansionResult(
      input.link.alias ?? input.link.targetPath,
      input.expansionState
    );
  }

  const nestedResult = renderBlockSourceLines({
    block: targetBlock,
    context: input.context,
    depth: input.depth + 1,
    expansionState: enterExpandedNode(input.expansionState, nodeKey),
  });

  return {
    text: capRenderedText(nestedResult.text, input.context.constraints.maxOutputChars),
    expansionState: exitExpandedNode(input.expansionState, nestedResult.expansionState),
  };
};

const rootExpansionState = (nodeKey: string): RenderExpansionState => ({
  pathNodeKeys: [nodeKey],
  expandedNodeCount: 0,
});

const enterExpandedNode = (state: RenderExpansionState, nodeKey: string): RenderExpansionState => ({
  pathNodeKeys: [...state.pathNodeKeys, nodeKey],
  expandedNodeCount: state.expandedNodeCount + 1,
});

const exitExpandedNode = (
  parentState: RenderExpansionState,
  nestedState: RenderExpansionState
): RenderExpansionState => ({
  pathNodeKeys: parentState.pathNodeKeys,
  expandedNodeCount: nestedState.expandedNodeCount,
});

const unchangedExpansionResult = (
  text: string,
  expansionState: RenderExpansionState
): RenderTextResult => ({
  text,
  expansionState,
});

const buildPageSections = (
  note: ParsedObsidianNote,
  lines: readonly RenderedLine[]
): readonly ObsidianPageSectionDraft[] => {
  const sectionBoundaries = [
    0,
    ...lines.flatMap((line, index) => {
      const isHeading =
        note.headings.some((heading) => heading.lineNumber === line.lineNumber) && index !== 0;

      return isHeading ? [index] : [];
    }),
    lines.length,
  ];
  const sectionRanges = sectionBoundaries
    .slice(0, -1)
    .map((startIndex, index) => ({
      startIndex,
      endIndex: sectionBoundaries[index + 1],
    }))
    .filter((range) => range.startIndex < range.endIndex);

  return sectionRanges.map((range, sectionIndex) => {
    const sectionLines = lines.slice(range.startIndex, range.endIndex);
    const draftLines = sectionLines.map<ObsidianPageSectionLineDraft>((line, lineIndex) => ({
      lineKey: `page:${note.externalId}:section:${sectionIndex}:line:${line.lineNumber}`,
      lineIndex,
      depth: line.depth,
      sourceBlockExternalId: line.sourceBlockExternalId,
      text: line.text,
      metadata: {
        source_path: note.sourcePath,
        line_number: line.lineNumber,
        heading_path: line.headingPath,
      },
    }));

    return {
      pageExternalId: note.externalId,
      sectionKey: `page:${note.externalId}:section:${sectionIndex}`,
      sectionIndex,
      text: draftLines.map((line) => line.text).join('\n'),
      lines: draftLines,
      metadata: {
        source_path: note.sourcePath,
        title: note.title,
      },
    };
  });
};

const buildPageOutline = (
  note: ParsedObsidianNote,
  lines: readonly RenderedLine[]
): ObsidianPageOutlineDraft => {
  const outlineSourceLines =
    note.headings.length === 0
      ? lines.slice(0, 32)
      : lines.filter((line) =>
          note.headings.some((heading) => heading.lineNumber === line.lineNumber)
        );
  const linesWithTitle = [
    {
      lineNumber: 0,
      text: note.title,
      depth: 0,
      headingPath: [],
    },
    ...outlineSourceLines,
  ];
  const outlineLines = linesWithTitle.map<ObsidianPageOutlineLineDraft>((line, index) => ({
    lineKey: `page:${note.externalId}:outline:${index}`,
    lineIndex: index,
    depth: line.depth,
    sourceBlockExternalId: 'sourceBlockExternalId' in line ? line.sourceBlockExternalId : undefined,
    text: line.text,
    metadata: {
      source_path: note.sourcePath,
      line_number: line.lineNumber,
      heading_path: line.headingPath,
    },
  }));

  return {
    pageExternalId: note.externalId,
    outlineKey: `page:${note.externalId}:outline`,
    text: outlineLines.map((line) => line.text).join('\n'),
    lines: outlineLines,
    metadata: {
      source_path: note.sourcePath,
      title: note.title,
    },
  };
};

const resolveHeadingPath = (note: ParsedObsidianNote, lineNumber: number): readonly string[] => {
  const matchingHeadings = note.headings.filter((candidate) => candidate.lineNumber <= lineNumber);

  return matchingHeadings.length === 0 ? [] : matchingHeadings[matchingHeadings.length - 1].path;
};

const estimateRenderedDepth = (line: string): number => {
  const listMatch = line.match(/^(\s*)[-*+]\s+/u);

  if (listMatch !== null) {
    return Math.floor(listMatch[1].replace(/\t/gu, '  ').length / 2);
  }

  const headingMatch = line.match(/^(#{1,6})\s+/u);

  return headingMatch === null ? 0 : headingMatch[1].length - 1;
};

// List/task lines keep their outline position as canonical two-space-per-depth
// leading indentation (depth counted like estimateRenderedDepth: tab = 2
// spaces, one level per 2 columns); interior whitespace is still collapsed.
const normalizeRenderedLine = (line: string): string => {
  const withoutHeading = line.replace(/^(#{1,6})\s+/u, '');
  const listMatch = withoutHeading.match(/^(\s*)[-*+]\s+([\s\S]*)$/u);

  if (listMatch === null) {
    return withoutHeading.replace(/\s+/gu, ' ').trim();
  }

  const depth = Math.floor(listMatch[1].replace(/\t/gu, '  ').length / 2);
  const taskMatch = listMatch[2].match(/^\[([ xX])\]\s+([\s\S]*)$/u);
  const marker = taskMatch === null ? '- ' : `[${taskMatch[1]}] `;
  const body = (taskMatch === null ? listMatch[2] : taskMatch[2])
    .replace(/\s+/gu, ' ')
    .trim();

  return `${'  '.repeat(depth)}${marker}${body}`;
};

const shouldIncludeRenderedLine = (text: string): boolean => {
  const trimmed = text.trim();

  return trimmed.length > 0 && !isLowInformationRenderedLine(trimmed);
};

const isLowInformationRenderedLine = (text: string): boolean => {
  const content = text
    .replace(/^-\s+/u, '')
    .replace(/^\[[ xX]\]\s+/u, '')
    .trim();

  if (content.length === 0) {
    return true;
  }

  if (/^(?:-{3,}|\*{3,}|_{3,})$/u.test(content)) {
    return true;
  }

  if (/^#[\p{L}\p{N}_/-]+(?:\s+#[\p{L}\p{N}_/-]+)*$/u.test(content)) {
    return true;
  }

  return content.replace(/[\p{P}\p{S}\p{Z}\s_#]+/gu, '').length === 0;
};

const capRenderedText = (text: string, maxChars: number): string =>
  text.length <= maxChars ? text : `${text.slice(0, maxChars).trim()} ...`;
