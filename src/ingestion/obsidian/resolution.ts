import { dirname, join, normalize } from 'node:path';

import {
  ObsidianBlockAnchor,
  ObsidianDerivedGraph,
  ObsidianLinkOccurrence,
  ObsidianMarkdownLinkOccurrence,
  ObsidianRelationDraft,
  ObsidianResolutionWarning,
  ParsedObsidianNote,
  ResolvedObsidianAttachmentReference,
  ResolvedObsidianLinkOccurrence,
} from './types';

interface NoteResolutionIndex {
  readonly noteByPath: Readonly<Record<string, ParsedObsidianNote | undefined>>;
  readonly pathByBasename: Readonly<Record<string, readonly string[] | undefined>>;
  readonly pathByAlias: Readonly<Record<string, readonly string[] | undefined>>;
  readonly blockByExternalId: Readonly<Record<string, ObsidianBlockAnchor | undefined>>;
  readonly blockExternalIdsByAnchorId: Readonly<Record<string, readonly string[] | undefined>>;
  readonly attachmentPathSet: ReadonlySet<string>;
  readonly attachmentPathByBasename: Readonly<Record<string, readonly string[] | undefined>>;
}

interface LinkResolutionResult {
  readonly resolved: ResolvedObsidianLinkOccurrence;
  readonly warning?: ObsidianResolutionWarning;
}

type AttachmentTargetResolution =
  | {
      readonly kind: 'none';
    }
  | {
      readonly kind: 'ambiguous';
      readonly candidates: readonly string[];
    }
  | {
      readonly kind: 'resolved';
      readonly targetAttachmentPath: string;
      readonly resolutionStrategy: string;
    };

interface MarkdownAttachmentResolutionResult {
  readonly reference?: ResolvedObsidianAttachmentReference;
  readonly warning?: ObsidianResolutionWarning;
}

export const deriveObsidianGraph = (input: {
  readonly notes: readonly ParsedObsidianNote[];
  readonly attachmentPaths: readonly string[];
}): ObsidianDerivedGraph => {
  const index = buildResolutionIndex(input);
  const linkResolutionResults = input.notes.flatMap((note) =>
    note.links.map((link) => resolveLink(link, note, index))
  );
  const markdownAttachmentResolutionResults = input.notes.flatMap((note) =>
    note.markdownLinks.flatMap((link) => resolveMarkdownAttachmentLink(link, note, index))
  );
  const resolvedLinks = linkResolutionResults.map((result) => result.resolved);
  const attachmentReferences = [
    ...resolvedLinks.flatMap((link) =>
      link.targetKind === 'attachment' && link.targetAttachmentPath !== undefined
        ? [
            {
              sourcePath: link.sourcePath,
              lineNumber: link.lineNumber,
              rawText: link.rawText,
              rawTarget: link.rawTarget,
              targetAttachmentPath: link.targetAttachmentPath,
              resolutionStrategy: link.resolutionStrategy ?? 'unknown',
              linkSyntax: 'wikilink' as const,
            },
          ]
        : []
    ),
    ...markdownAttachmentResolutionResults.flatMap((result) =>
      result.reference === undefined ? [] : [result.reference]
    ),
  ];
  const warnings = [
    ...linkResolutionResults.flatMap((result) =>
      result.warning === undefined ? [] : [result.warning]
    ),
    ...markdownAttachmentResolutionResults.flatMap((result) =>
      result.warning === undefined ? [] : [result.warning]
    ),
  ];
  const outlineRelations = deriveOutlineRelations(input.notes);
  const linkRelations = deriveLinkRelations(resolvedLinks, input.notes);
  const relations = aggregateRelations([...outlineRelations, ...linkRelations]);
  const referencedAttachmentPaths = uniqueValues(
    attachmentReferences.map((reference) => reference.targetAttachmentPath)
  );

  return {
    relations,
    resolvedLinks,
    attachmentReferences,
    referencedAttachmentPaths,
    warnings,
    unresolvedLinkCount: resolvedLinks.filter((link) => link.targetKind === 'unresolved').length,
    ambiguousLinkCount: warnings.filter((warning) => warning.code.includes('ambiguous')).length,
  };
};

export const buildBlockExternalIds = (
  notes: readonly ParsedObsidianNote[]
): Readonly<Record<string, string>> => {
  const allBlocks = notes.flatMap((note) => note.blocks);
  const anchorCounts = allBlocks.reduce<Record<string, number>>(
    (accumulator, block) => ({
      ...accumulator,
      [block.anchorId]: (accumulator[block.anchorId] ?? 0) + 1,
    }),
    {}
  );

  return allBlocks.reduce<Record<string, string>>((accumulator, block) => {
    const externalId =
      anchorCounts[block.anchorId] === 1 ? block.anchorId : `${block.pagePath}#^${block.anchorId}`;

    return {
      ...accumulator,
      [`${block.pagePath}#^${block.anchorId}`]: externalId,
    };
  }, {});
};

export const normalizeObsidianBlockExternalIds = (
  notes: readonly ParsedObsidianNote[]
): readonly ParsedObsidianNote[] => {
  const blockExternalIdByAddress = buildBlockExternalIds(notes);

  return notes.map((note) => ({
    ...note,
    blocks: note.blocks.map((block) => ({
      ...block,
      externalId:
        blockExternalIdByAddress[`${block.pagePath}#^${block.anchorId}`] ?? block.externalId,
    })),
  }));
};

const buildResolutionIndex = (input: {
  readonly notes: readonly ParsedObsidianNote[];
  readonly attachmentPaths: readonly string[];
}): NoteResolutionIndex => {
  const noteByPath = input.notes.reduce<Readonly<Record<string, ParsedObsidianNote | undefined>>>(
    (accumulator, note) => ({
      ...accumulator,
      [note.externalId]: note,
      [note.sourcePath]: note,
    }),
    {}
  );
  const pathByBasename = groupPathsByKey(
    input.notes.flatMap((note) =>
      [note.title, lastPathSegment(note.externalId)].map((basenameOrTitle) => ({
        key: normalizeResolutionKey(basenameOrTitle),
        path: note.externalId,
      }))
    )
  );
  const pathByAlias = groupPathsByKey(
    input.notes.flatMap((note) =>
      [note.title, ...note.frontmatter.aliases].map((alias) => ({
        key: normalizeResolutionKey(alias),
        path: note.externalId,
      }))
    )
  );
  const blockExternalIdByAnchorAddress = buildBlockExternalIds(input.notes);
  const allBlocks = input.notes.flatMap((note) =>
    note.blocks.map((block) => ({
      ...block,
      externalId:
        blockExternalIdByAnchorAddress[`${block.pagePath}#^${block.anchorId}`] ?? block.externalId,
    }))
  );
  const blockByExternalId = allBlocks.reduce<
    Readonly<Record<string, ObsidianBlockAnchor | undefined>>
  >(
    (accumulator, block) => ({
      ...accumulator,
      [block.externalId]: block,
    }),
    {}
  );
  const blockExternalIdsByAnchorId = groupPathsByKey(
    allBlocks.map((block) => ({
      key: block.anchorId,
      path: block.externalId,
    }))
  );
  const normalizedAttachmentPaths = input.attachmentPaths.map(stripLeadingSlash);
  const attachmentPathSet = new Set(normalizedAttachmentPaths);
  const attachmentPathByBasename = groupPathsByKey(
    normalizedAttachmentPaths.map((path) => ({
      key: normalizeResolutionKey(lastPathSegment(path)),
      path,
    }))
  );

  return {
    noteByPath,
    pathByBasename,
    pathByAlias,
    blockByExternalId,
    blockExternalIdsByAnchorId,
    attachmentPathSet,
    attachmentPathByBasename,
  };
};

const resolveLink = (
  link: ObsidianLinkOccurrence,
  sourceNote: ParsedObsidianNote,
  index: NoteResolutionIndex
): LinkResolutionResult => {
  const mediaResolution = resolveAttachmentLink(link, sourceNote, index);

  if (mediaResolution !== null) {
    return mediaResolution;
  }

  const pageResolution = resolvePageLink(link, sourceNote, index);

  if (pageResolution.note === undefined) {
    return {
      resolved: {
        ...link,
        targetKind: 'unresolved',
        unresolvedReason: pageResolution.reason,
      },
      warning: {
        code: pageResolution.warningCode,
        message: `Unable to resolve Obsidian link target "${link.rawTarget}" from ${link.sourcePath}.`,
        context: {
          source_path: link.sourcePath,
          raw_target: link.rawTarget,
          line_number: link.lineNumber,
          reason: pageResolution.reason,
        },
      },
    };
  }

  if (link.subpath?.kind === 'block') {
    return resolveBlockLink(link, pageResolution.note, pageResolution.strategy, index);
  }

  return {
    resolved: {
      ...link,
      targetKind: 'page',
      targetPagePath: pageResolution.note.externalId,
      resolutionStrategy: pageResolution.strategy,
    },
  };
};

const resolveAttachmentLink = (
  link: ObsidianLinkOccurrence,
  sourceNote: ParsedObsidianNote,
  index: NoteResolutionIndex
): LinkResolutionResult | null => {
  const targetResolution = resolveAttachmentTarget({
    targetPath: link.targetPath,
    pathMode: 'obsidian',
    sourceNote,
    index,
  });

  if (targetResolution.kind === 'none') {
    return null;
  }

  if (targetResolution.kind === 'ambiguous') {
    return {
      resolved: {
        ...link,
        targetKind: 'unresolved',
        unresolvedReason: 'ambiguous_attachment',
      },
      warning: {
        code: 'ambiguous_attachment_link',
        message: `Ambiguous attachment link "${link.rawTarget}" from ${link.sourcePath}.`,
        context: {
          source_path: link.sourcePath,
          raw_target: link.rawTarget,
          candidates: targetResolution.candidates,
        },
      },
    };
  }

  return {
    resolved: {
      ...link,
      targetKind: 'attachment',
      targetAttachmentPath: targetResolution.targetAttachmentPath,
      resolutionStrategy: targetResolution.resolutionStrategy,
    },
  };
};

const resolveMarkdownAttachmentLink = (
  link: ObsidianMarkdownLinkOccurrence,
  sourceNote: ParsedObsidianNote,
  index: NoteResolutionIndex
): readonly MarkdownAttachmentResolutionResult[] => {
  if (isRemoteMarkdownHref(link.href)) {
    return [];
  }

  const targetResolution = resolveAttachmentTarget({
    targetPath: link.href,
    pathMode: 'markdown',
    sourceNote,
    index,
  });

  if (targetResolution.kind === 'none') {
    return [];
  }

  if (targetResolution.kind === 'ambiguous') {
    return [
      {
        warning: {
          code: 'ambiguous_markdown_attachment_link',
          message: `Ambiguous Markdown attachment link "${link.href}" from ${link.sourcePath}.`,
          context: {
            source_path: link.sourcePath,
            raw_target: link.href,
            line_number: link.lineNumber,
            candidates: targetResolution.candidates,
          },
        },
      },
    ];
  }

  return [
    {
      reference: {
        sourcePath: link.sourcePath,
        lineNumber: link.lineNumber,
        rawText: link.rawText,
        rawTarget: link.href,
        targetAttachmentPath: targetResolution.targetAttachmentPath,
        resolutionStrategy: targetResolution.resolutionStrategy,
        linkSyntax: 'markdown',
      },
    },
  ];
};

const resolveAttachmentTarget = (input: {
  readonly targetPath: string;
  readonly pathMode: 'obsidian' | 'markdown';
  readonly sourceNote: ParsedObsidianNote;
  readonly index: NoteResolutionIndex;
}): AttachmentTargetResolution => {
  const normalizedPath = stripLeadingSlash(
    input.pathMode === 'markdown'
      ? normalizeMarkdownAttachmentPathFromSource(input.sourceNote.externalId, input.targetPath)
      : normalizeTargetPathFromSource(input.sourceNote.externalId, input.targetPath)
  );
  const exactResolution = input.index.attachmentPathSet.has(normalizedPath)
    ? normalizedPath
    : undefined;

  if (exactResolution !== undefined) {
    return {
      kind: 'resolved',
      targetAttachmentPath: exactResolution,
      resolutionStrategy:
        input.pathMode === 'markdown'
          ? 'source_relative_markdown_attachment_path'
          : 'source_relative_attachment_path',
    };
  }

  const basenameKey = normalizeResolutionKey(
    lastPathSegment(stripUrlQueryAndFragment(input.targetPath))
  );
  const basenameCandidates = input.index.attachmentPathByBasename[basenameKey] ?? [];
  const candidates = uniqueValues(basenameCandidates);

  if (candidates.length === 0) {
    return {
      kind: 'none',
    };
  }

  if (candidates.length > 1) {
    return {
      kind: 'ambiguous',
      candidates,
    };
  }

  return {
    kind: 'resolved',
    targetAttachmentPath: candidates[0],
    resolutionStrategy: 'unique_attachment_basename',
  };
};

const resolvePageLink = (
  link: ObsidianLinkOccurrence,
  sourceNote: ParsedObsidianNote,
  index: NoteResolutionIndex
): {
  readonly note?: ParsedObsidianNote;
  readonly strategy?: string;
  readonly reason?: string;
  readonly warningCode: string;
} => {
  const targetPath = link.targetPath.length === 0 ? sourceNote.externalId : link.targetPath;
  const sourceRelativePath = normalizeTargetPathFromSource(sourceNote.externalId, targetPath);
  const exactCandidates = [
    stripMarkdownExtension(stripLeadingSlash(targetPath)),
    stripMarkdownExtension(stripLeadingSlash(sourceRelativePath)),
  ];
  const exact = exactCandidates
    .map((candidate) => index.noteByPath[candidate])
    .find((note) => note !== undefined);

  if (exact !== undefined) {
    return {
      note: exact,
      strategy: 'exact_or_source_relative_path',
      warningCode: 'unresolved_page_link',
    };
  }

  const sameFolderCandidate = stripMarkdownExtension(
    stripLeadingSlash(join(dirname(sourceNote.externalId), targetPath))
  );
  const sameFolder = index.noteByPath[sameFolderCandidate];

  if (sameFolder !== undefined) {
    return {
      note: sameFolder,
      strategy: 'same_folder_basename',
      warningCode: 'unresolved_page_link',
    };
  }

  const basenameCandidates = index.pathByBasename[normalizeResolutionKey(targetPath)] ?? [];
  const aliasCandidates = index.pathByAlias[normalizeResolutionKey(targetPath)] ?? [];
  const candidates = uniqueValues([...basenameCandidates, ...aliasCandidates]);

  if (candidates.length === 1) {
    return {
      note: index.noteByPath[candidates[0]],
      strategy: basenameCandidates.length === 1 ? 'unique_basename' : 'unique_alias',
      warningCode: 'unresolved_page_link',
    };
  }

  return {
    reason: candidates.length > 1 ? 'ambiguous_page_target' : 'not_found',
    warningCode: candidates.length > 1 ? 'ambiguous_page_link' : 'unresolved_page_link',
  };
};

const resolveBlockLink = (
  link: ObsidianLinkOccurrence,
  targetNote: ParsedObsidianNote,
  pageStrategy: string | undefined,
  index: NoteResolutionIndex
): LinkResolutionResult => {
  const blockId = link.subpath?.kind === 'block' ? link.subpath.blockId : '';
  const inPageBlock = targetNote.blocks.find((block) => block.anchorId === blockId);
  const externalId =
    inPageBlock === undefined
      ? resolveGlobalBlockExternalId(blockId, index)
      : index.blockExternalIdsByAnchorId[blockId]?.find(
          (candidate) => index.blockByExternalId[candidate]?.pagePath === targetNote.sourcePath
        );

  if (externalId === undefined) {
    return {
      resolved: {
        ...link,
        targetKind: 'unresolved',
        targetPagePath: targetNote.externalId,
        unresolvedReason: 'block_not_found',
      },
      warning: {
        code: 'unresolved_block_link',
        message: `Unable to resolve Obsidian block target "${link.rawTarget}" from ${link.sourcePath}.`,
        context: {
          source_path: link.sourcePath,
          target_page_path: targetNote.sourcePath,
          block_id: blockId,
          line_number: link.lineNumber,
        },
      },
    };
  }

  return {
    resolved: {
      ...link,
      targetKind: 'block',
      targetPagePath: targetNote.externalId,
      targetBlockExternalId: externalId,
      resolutionStrategy: `${pageStrategy ?? 'page'}:block_id`,
    },
  };
};

const resolveGlobalBlockExternalId = (
  blockId: string,
  index: NoteResolutionIndex
): string | undefined => {
  const candidates = index.blockExternalIdsByAnchorId[blockId] ?? [];

  return candidates.length === 1 ? candidates[0] : undefined;
};

const deriveOutlineRelations = (
  notes: readonly ParsedObsidianNote[]
): readonly ObsidianRelationDraft[] =>
  notes.flatMap((note) =>
    note.blocks.map((block) => ({
      fromExternalId: note.externalId,
      fromRecordTypeKey: 'note_page' as const,
      toExternalId: block.externalId,
      toRecordTypeKey: 'note_block' as const,
      relationType: 'outline_parent' as const,
      metadata: {
        parent_type: 'page',
        source_path: note.sourcePath,
        sibling_index: block.siblingIndex,
        line_start: block.lineStart,
        line_end: block.lineEnd,
        heading_path: block.headingPath,
        list_depth: block.listDepth,
      },
    }))
  );

const deriveLinkRelations = (
  resolvedLinks: readonly ResolvedObsidianLinkOccurrence[],
  notes: readonly ParsedObsidianNote[]
): readonly ObsidianRelationDraft[] => {
  const noteByPath = notes.reduce<Readonly<Record<string, ParsedObsidianNote | undefined>>>(
    (accumulator, note) => ({
      ...accumulator,
      [note.sourcePath]: note,
    }),
    {}
  );

  return resolvedLinks.flatMap((link) => {
    if (link.targetKind !== 'page' && link.targetKind !== 'block') {
      return [];
    }

    const sourceNote = noteByPath[link.sourcePath];

    if (sourceNote === undefined) {
      return [];
    }

    const sourceBlock = sourceNote.blocks.find(
      (block) => block.lineStart <= link.lineNumber && block.lineEnd >= link.lineNumber
    );
    const fromRecordTypeKey =
      sourceBlock === undefined ? ('note_page' as const) : ('note_block' as const);
    const fromExternalId = sourceBlock?.externalId ?? sourceNote.externalId;
    const relationType = toRelationType(link);

    return [
      {
        fromExternalId,
        fromRecordTypeKey,
        toExternalId:
          link.targetKind === 'page'
            ? (link.targetPagePath ?? '')
            : (link.targetBlockExternalId ?? ''),
        toRecordTypeKey:
          link.targetKind === 'page' ? ('note_page' as const) : ('note_block' as const),
        relationType,
        metadata: {
          source_path: link.sourcePath,
          raw_text: link.rawText,
          raw_target: link.rawTarget,
          alias: link.alias ?? null,
          line_number: link.lineNumber,
          start_column: link.startColumn,
          end_column: link.endColumn,
          embed: link.embed,
          resolution_strategy: link.resolutionStrategy ?? null,
        },
      },
    ];
  });
};

const toRelationType = (
  link: ResolvedObsidianLinkOccurrence
): ObsidianRelationDraft['relationType'] => {
  if (link.targetKind === 'block') {
    return link.embed ? 'embed_block' : 'ref_block';
  }

  return link.embed ? 'embed_page' : 'ref_page';
};

const aggregateRelations = (
  relations: readonly ObsidianRelationDraft[]
): readonly ObsidianRelationDraft[] => {
  const grouped = relations.reduce<Readonly<Record<string, readonly ObsidianRelationDraft[]>>>(
    (accumulator, relation) => ({
      ...accumulator,
      [relationKey(relation)]: [...(accumulator[relationKey(relation)] ?? []), relation],
    }),
    {}
  );

  return Object.values(grouped).map((rows) => {
    const first = rows[0];

    return {
      ...first,
      metadata: {
        ...first.metadata,
        occurrence_count: rows.length,
        occurrences: rows.map((row) => row.metadata),
      },
    };
  });
};

const normalizeTargetPathFromSource = (sourceExternalId: string, targetPath: string): string => {
  if (targetPath.length === 0) {
    return sourceExternalId;
  }

  if (targetPath.includes('/')) {
    return stripMarkdownExtension(stripLeadingSlash(targetPath));
  }

  return stripMarkdownExtension(
    normalize(join(dirname(sourceExternalId), targetPath)).replace(/\\/gu, '/')
  );
};

const normalizeMarkdownAttachmentPathFromSource = (
  sourceExternalId: string,
  targetPath: string
): string => {
  const cleanTargetPath = stripUrlQueryAndFragment(targetPath).replace(/\\/gu, '/');

  if (cleanTargetPath.startsWith('/')) {
    return stripLeadingSlash(cleanTargetPath);
  }

  return normalize(join(dirname(sourceExternalId), cleanTargetPath)).replace(/\\/gu, '/');
};

const stripUrlQueryAndFragment = (value: string): string => value.split(/[?#]/u)[0];

const isRemoteMarkdownHref = (value: string): boolean => {
  const trimmed = value.trim();

  return /^[a-z][a-z0-9+.-]*:/iu.test(trimmed) || trimmed.startsWith('//');
};

const groupPathsByKey = (
  entries: readonly { readonly key: string; readonly path: string }[]
): Readonly<Record<string, readonly string[] | undefined>> =>
  entries.reduce<Readonly<Record<string, readonly string[] | undefined>>>(
    (accumulator, entry) => ({
      ...accumulator,
      [entry.key]: uniqueValues([...(accumulator[entry.key] ?? []), entry.path]),
    }),
    {}
  );

const relationKey = (relation: ObsidianRelationDraft): string =>
  `${relation.fromRecordTypeKey}:${relation.fromExternalId}::${relation.toRecordTypeKey}:${relation.toExternalId}::${relation.relationType}`;

const normalizeResolutionKey = (value: string): string =>
  stripMarkdownExtension(value).trim().toLocaleLowerCase();

const stripMarkdownExtension = (value: string): string => value.replace(/\.md$/iu, '');

const stripLeadingSlash = (value: string): string =>
  value.replace(/^\/+/u, '').replace(/\\/gu, '/');

const lastPathSegment = (value: string): string => {
  const segments = value.split('/');

  return segments[segments.length - 1] ?? value;
};

const uniqueValues = <T>(values: readonly T[]): readonly T[] =>
  values.reduce<readonly T[]>(
    (accumulator, value) => (accumulator.includes(value) ? accumulator : [...accumulator, value]),
    []
  );
