import { normalizeText } from '../shared/text-normalization';

import {
  ParsedRoamBlock,
  ParsedRoamPage,
  RoamDerivedGraph,
  RoamRelationDraft,
  RoamRelationType,
  RoamSyntaxOccurrence,
  RoamValidationWarning,
} from './types';

interface ReferenceOccurrence {
  readonly fromUid: string;
  readonly toUid: string;
  readonly relationType: RoamRelationType;
  readonly aliasLabel?: string;
  readonly source: 'refs' | 'syntax';
  readonly syntaxKind?: string;
  readonly unresolved: boolean;
  readonly rawPayload?: string;
}

export const deriveRoamGraphRelations = (input: {
  readonly pages: readonly ParsedRoamPage[];
  readonly blocks: readonly ParsedRoamBlock[];
}): RoamDerivedGraph => {
  const pageUidSet = new Set(input.pages.map((page) => page.uid));
  const blockUidSet = new Set(input.blocks.map((block) => block.uid));
  const pageTitleResolution = buildPageTitleResolution(input.pages);
  const outlineRelations = [
    ...derivePageOutlineRelations(input.pages),
    ...deriveBlockOutlineRelations(input.blocks),
  ];

  const { relationDrafts: referenceRelations, warnings, unresolvedCount } =
    deriveReferenceRelations({
      blocks: input.blocks,
      pageUidSet,
      blockUidSet,
      pageUidByNormalizedTitle: pageTitleResolution.pageUidByNormalizedTitle,
    });
  const allRelations = [...outlineRelations, ...referenceRelations];
  const placeholders = buildPlaceholderDrafts(allRelations, pageUidSet, blockUidSet);

  return {
    relations: allRelations,
    placeholders,
    warnings: [...pageTitleResolution.warnings, ...warnings],
    unresolvedRefCount: unresolvedCount,
  };
};

const derivePageOutlineRelations = (
  pages: readonly ParsedRoamPage[],
): readonly RoamRelationDraft[] =>
  pages.flatMap((page) =>
    page.topLevelBlockUids.map((blockUid, siblingIndex) => ({
      fromUid: page.uid,
      toUid: blockUid,
      relationType: 'outline_parent' as const,
      metadata: {
        parent_type: 'page',
        sibling_index: siblingIndex,
      },
    })),
  );

const deriveBlockOutlineRelations = (
  blocks: readonly ParsedRoamBlock[],
): readonly RoamRelationDraft[] =>
  blocks.flatMap((block) =>
    block.childBlockUids.map((childUid, siblingIndex) => ({
      fromUid: block.uid,
      toUid: childUid,
      relationType: 'outline_parent' as const,
      metadata: {
        parent_type: 'block',
        sibling_index: siblingIndex,
      },
    })),
  );

const deriveReferenceRelations = (input: {
  readonly blocks: readonly ParsedRoamBlock[];
  readonly pageUidSet: ReadonlySet<string>;
  readonly blockUidSet: ReadonlySet<string>;
  readonly pageUidByNormalizedTitle: Readonly<Record<string, string | undefined>>;
}): {
  readonly relationDrafts: readonly RoamRelationDraft[];
  readonly warnings: readonly RoamValidationWarning[];
  readonly unresolvedCount: number;
} => {
  const perBlockResult = input.blocks.map((block) => {
    const fallbackPageRefUids = deriveFallbackPageRefUidsForBlock(
      block,
      input.pageUidByNormalizedTitle,
    );
    const syntaxOccurrences = deriveSyntaxReferenceOccurrences({
      block,
      pageUidSet: input.pageUidSet,
      blockUidSet: input.blockUidSet,
      pageUidByNormalizedTitle: input.pageUidByNormalizedTitle,
      fallbackPageRefUids,
    });
    const refsOccurrences = deriveRefsArrayOccurrences({
      block,
      syntaxOccurrences: syntaxOccurrences.occurrences,
      pageUidSet: input.pageUidSet,
      blockUidSet: input.blockUidSet,
    });
    const combined = [...syntaxOccurrences.occurrences, ...refsOccurrences];

    return {
      blockUid: block.uid,
      occurrences: combined,
      warnings: syntaxOccurrences.warnings,
    };
  });

  const allOccurrences = perBlockResult.flatMap((row) => row.occurrences);
  const warnings = perBlockResult.flatMap((row) => row.warnings);
  const aggregatedMap = allOccurrences.reduce<Record<string, readonly ReferenceOccurrence[]>>(
    (accumulator, occurrence) => {
      const key = `${occurrence.fromUid}::${occurrence.toUid}::${occurrence.relationType}`;

      return {
        ...accumulator,
        [key]: [...(accumulator[key] ?? []), occurrence],
      };
    },
    {},
  );
  const relationDrafts = Object.values(aggregatedMap).map((occurrences) =>
    aggregateReferenceOccurrences(occurrences),
  );

  return {
    relationDrafts,
    warnings,
    unresolvedCount: allOccurrences.filter((occurrence) => occurrence.unresolved).length,
  };
};

const deriveSyntaxReferenceOccurrences = (input: {
  readonly block: ParsedRoamBlock;
  readonly pageUidSet: ReadonlySet<string>;
  readonly blockUidSet: ReadonlySet<string>;
  readonly pageUidByNormalizedTitle: Readonly<Record<string, string | undefined>>;
  readonly fallbackPageRefUids: readonly string[];
}): {
  readonly occurrences: readonly ReferenceOccurrence[];
  readonly warnings: readonly RoamValidationWarning[];
} => {
  const resolved = input.block.syntaxOccurrences.reduce<{
    readonly occurrences: readonly ReferenceOccurrence[];
    readonly warnings: readonly RoamValidationWarning[];
    readonly remainingFallbackPageRefUids: readonly string[];
  }>(
    (accumulator, occurrence) => {
      const resolved = resolveOccurrenceTargetUid({
        occurrence,
        block: input.block,
        pageUidSet: input.pageUidSet,
        blockUidSet: input.blockUidSet,
        pageUidByNormalizedTitle: input.pageUidByNormalizedTitle,
        fallbackPageRefUids: accumulator.remainingFallbackPageRefUids,
      });

      if (resolved === null) {
        return accumulator;
      }

      return {
        occurrences:
          resolved.occurrence === undefined
            ? accumulator.occurrences
            : [...accumulator.occurrences, resolved.occurrence],
        warnings: [...accumulator.warnings, ...(resolved.warning ? [resolved.warning] : [])],
        remainingFallbackPageRefUids:
          resolved.consumedFallbackUid === undefined
            ? accumulator.remainingFallbackPageRefUids
            : removeFirstValue(
                accumulator.remainingFallbackPageRefUids,
                resolved.consumedFallbackUid,
              ),
      };
    },
    {
      occurrences: [],
      warnings: [],
      remainingFallbackPageRefUids: input.fallbackPageRefUids,
    },
  );

  return {
    occurrences: resolved.occurrences,
    warnings: resolved.warnings,
  };
};

const resolveOccurrenceTargetUid = (input: {
  readonly occurrence: RoamSyntaxOccurrence;
  readonly block: ParsedRoamBlock;
  readonly pageUidSet: ReadonlySet<string>;
  readonly blockUidSet: ReadonlySet<string>;
  readonly pageUidByNormalizedTitle: Readonly<Record<string, string | undefined>>;
  readonly fallbackPageRefUids: readonly string[];
}): {
  readonly occurrence?: ReferenceOccurrence;
  readonly warning?: RoamValidationWarning;
  readonly consumedFallbackUid?: string;
} | null => {
  const relationType = toRelationType(input.occurrence.kind);

  if (relationType === null) {
    return null;
  }

  if (
    input.occurrence.kind === 'block_ref' ||
    input.occurrence.kind === 'block_alias' ||
    input.occurrence.kind === 'block_embed'
  ) {
    const blockUid = input.occurrence.blockUid;

    if (blockUid === undefined) {
      return null;
    }

    const unresolved = !input.blockUidSet.has(blockUid);

    return {
      occurrence: {
        fromUid: input.block.uid,
        toUid: blockUid,
        relationType,
        aliasLabel: input.occurrence.aliasText,
        source: 'syntax',
        syntaxKind: input.occurrence.kind,
        unresolved,
        rawPayload: input.occurrence.rawText,
      },
    };
  }

  const pageTitle = input.occurrence.pageTitle;

  if (pageTitle === undefined) {
    return null;
  }

  const normalizedPageTitle = normalizeText(pageTitle).normalizedText;
  const knownPageUid = input.pageUidByNormalizedTitle[normalizedPageTitle];
  const fallbackPageUid =
    knownPageUid === undefined
      ? selectFallbackPageRefUid(
          input.fallbackPageRefUids,
          input.pageUidSet,
          input.blockUidSet,
        )
      : undefined;
  const targetUid = knownPageUid ?? fallbackPageUid;

  if (targetUid === undefined) {
    return {
      warning: {
        code: 'unresolved_page_title_reference',
        message: `Block uid=${input.block.uid} references page title "${pageTitle}" that was not found in this export and had no unambiguous UID evidence in refs arrays.`,
        context: {
          blockUid: input.block.uid,
          pageTitle,
        },
      },
    };
  }

  const unresolved = !input.pageUidSet.has(targetUid);

  return {
    occurrence: {
      fromUid: input.block.uid,
      toUid: targetUid,
      relationType,
      aliasLabel: input.occurrence.aliasText,
      source: 'syntax',
      syntaxKind: input.occurrence.kind,
      unresolved,
      rawPayload: input.occurrence.rawText,
    },
    consumedFallbackUid: fallbackPageUid,
    warning:
      knownPageUid !== undefined
        ? undefined
        : {
            code: 'unresolved_page_title_reference',
            message: `Block uid=${input.block.uid} references page title "${pageTitle}" that was not found in this export; using refs-array UID evidence instead.`,
            context: {
              blockUid: input.block.uid,
              pageTitle,
              resolvedUid: targetUid,
            },
          },
  };
};

const deriveRefsArrayOccurrences = (input: {
  readonly block: ParsedRoamBlock;
  readonly syntaxOccurrences: readonly ReferenceOccurrence[];
  readonly pageUidSet: ReadonlySet<string>;
  readonly blockUidSet: ReadonlySet<string>;
}): readonly ReferenceOccurrence[] => {
  const syntaxTypeByUid = input.syntaxOccurrences.reduce<
    Readonly<Record<string, RoamRelationType | undefined>>
  >(
    (accumulator, occurrence) => ({
      ...accumulator,
      [occurrence.toUid]: occurrence.relationType,
    }),
    {},
  );

  return input.block.refsUids.map((targetUid) => {
    const relationType = resolveRefsRelationType({
      targetUid,
      syntaxTypeByUid,
      pageUidSet: input.pageUidSet,
      blockUidSet: input.blockUidSet,
    });
    const unresolved = !input.pageUidSet.has(targetUid) && !input.blockUidSet.has(targetUid);

    return {
      fromUid: input.block.uid,
      toUid: targetUid,
      relationType,
      source: 'refs' as const,
      unresolved,
    };
  });
};

const resolveRefsRelationType = (input: {
  readonly targetUid: string;
  readonly syntaxTypeByUid: Readonly<Record<string, RoamRelationType | undefined>>;
  readonly pageUidSet: ReadonlySet<string>;
  readonly blockUidSet: ReadonlySet<string>;
}): RoamRelationType => {
  const syntaxDerived = input.syntaxTypeByUid[input.targetUid];

  if (syntaxDerived !== undefined) {
    return syntaxDerived;
  }

  if (input.pageUidSet.has(input.targetUid)) {
    return 'ref_page';
  }

  if (input.blockUidSet.has(input.targetUid)) {
    return 'ref_block';
  }

  return 'ref_page';
};

const aggregateReferenceOccurrences = (
  occurrences: readonly ReferenceOccurrence[],
): RoamRelationDraft => {
  const first = occurrences[0];
  const aliasLabels = unique(
    occurrences
      .map((occurrence) => occurrence.aliasLabel)
      .filter((value): value is string => value !== undefined && value.trim().length > 0),
  ).slice(0, 8);
  const sources = unique(occurrences.map((occurrence) => occurrence.source)).sort();
  const syntaxKinds = unique(
    occurrences
      .map((occurrence) => occurrence.syntaxKind)
      .filter((value): value is string => value !== undefined),
  ).sort();
  const rawPayloadSamples = unique(
    occurrences
      .map((occurrence) => occurrence.rawPayload)
      .filter((value): value is string => value !== undefined),
  ).slice(0, 3);

  return {
    fromUid: first.fromUid,
    toUid: first.toUid,
    relationType: first.relationType,
    metadata: {
      occurrence_count: occurrences.length,
      source: sources.length === 1 ? sources[0] : 'both',
      sources,
      syntax_kinds: syntaxKinds,
      alias_labels: aliasLabels,
      unresolved: occurrences.some((occurrence) => occurrence.unresolved),
      raw_payload_samples: rawPayloadSamples,
    },
  };
};

const buildPlaceholderDrafts = (
  relations: readonly RoamRelationDraft[],
  pageUidSet: ReadonlySet<string>,
  blockUidSet: ReadonlySet<string>,
) => {
  const unresolvedPlaceholders = relations
    .filter((relation) => !pageUidSet.has(relation.toUid) && !blockUidSet.has(relation.toUid))
    .map((relation) => ({
      uid: relation.toUid,
      inferredRecordTypeKey:
        relation.relationType === 'ref_page' || relation.relationType === 'embed_page'
          ? ('note_page' as const)
          : ('note_block' as const),
      reason: 'unresolved_reference',
    }));

  return uniqueBy(
    unresolvedPlaceholders,
    (placeholder) => `${placeholder.inferredRecordTypeKey}::${placeholder.uid}`,
  );
};

const buildPageTitleResolution = (
  pages: readonly ParsedRoamPage[],
): {
  readonly pageUidByNormalizedTitle: Readonly<Record<string, string | undefined>>;
  readonly warnings: readonly RoamValidationWarning[];
} => {
  const grouped = pages.reduce<Readonly<Record<string, readonly ParsedRoamPage[]>>>(
    (accumulator, page) => ({
      ...accumulator,
      [page.titleNormalized]: [...(accumulator[page.titleNormalized] ?? []), page],
    }),
    {},
  );

  const keys = Object.keys(grouped).sort((left, right) => left.localeCompare(right));
  const pageUidByNormalizedTitle = keys.reduce<
    Readonly<Record<string, string | undefined>>
  >(
    (accumulator, key) => ({
      ...accumulator,
      [key]: grouped[key]
        .slice()
        .sort((left, right) => left.uid.localeCompare(right.uid))[0].uid,
    }),
    {},
  );
  const warnings = keys
    .filter((key) => grouped[key].length > 1)
    .map((key) => ({
      code: 'duplicate_page_title',
      message: `Multiple pages share normalized title "${key}". Deterministically selecting the lowest UID for title-based syntax resolution.`,
      context: {
        title: key,
        pageUids: grouped[key].map((page) => page.uid).sort(),
      },
    }));

  return {
    pageUidByNormalizedTitle,
    warnings,
  };
};

const toRelationType = (kind: string): RoamRelationType | null => {
  if (kind === 'block_embed') {
    return 'embed_block';
  }

  if (kind === 'page_embed') {
    return 'embed_page';
  }

  if (kind === 'page_ref' || kind === 'page_alias' || kind === 'page_embed_variant' || kind === 'tag_ref') {
    return 'ref_page';
  }

  if (kind === 'block_ref' || kind === 'block_alias') {
    return 'ref_block';
  }

  return null;
};

const unique = <T>(values: readonly T[]): T[] =>
  values.reduce<T[]>(
    (accumulator, value) =>
      accumulator.includes(value) ? accumulator : [...accumulator, value],
    [],
  );

const uniqueBy = <T>(
  values: readonly T[],
  selectKey: (value: T) => string,
): readonly T[] => {
  const seen = new Set<string>();

  return values.filter((value) => {
    const key = selectKey(value);

    if (seen.has(key)) {
      return false;
    }

    seen.add(key);

    return true;
  });
};

const deriveFallbackPageRefUidsForBlock = (
  block: ParsedRoamBlock,
  pageUidByNormalizedTitle: Readonly<Record<string, string | undefined>>,
): readonly string[] => {
  const explicitBlockTargetUids = block.syntaxOccurrences.flatMap((occurrence) =>
    (occurrence.kind === 'block_ref' ||
      occurrence.kind === 'block_alias' ||
      occurrence.kind === 'block_embed') &&
    occurrence.blockUid !== undefined
      ? [occurrence.blockUid]
      : [],
  );
  const resolvedPageTargetUids = block.syntaxOccurrences.flatMap((occurrence) => {
    if (
      occurrence.kind !== 'page_ref' &&
      occurrence.kind !== 'page_alias' &&
      occurrence.kind !== 'page_embed' &&
      occurrence.kind !== 'page_embed_variant' &&
      occurrence.kind !== 'tag_ref'
    ) {
      return [];
    }

    if (occurrence.pageTitle === undefined) {
      return [];
    }

    const normalizedTitle = normalizeText(occurrence.pageTitle).normalizedText;
    const resolvedUid = pageUidByNormalizedTitle[normalizedTitle];

    return resolvedUid === undefined ? [] : [resolvedUid];
  });
  const consumedTargetUids = unique([
    ...explicitBlockTargetUids,
    ...resolvedPageTargetUids,
  ]);

  return unique(
    block.refsUids.filter(
      (targetUid) => !consumedTargetUids.includes(targetUid),
    ),
  );
};

const selectFallbackPageRefUid = (
  fallbackPageRefUids: readonly string[],
  pageUidSet: ReadonlySet<string>,
  blockUidSet: ReadonlySet<string>,
): string | undefined => {
  const nonBlockCandidates = fallbackPageRefUids.filter((uid) => !blockUidSet.has(uid));
  const unresolvedPageCandidates = nonBlockCandidates.filter(
    (uid) => !pageUidSet.has(uid),
  );

  if (unresolvedPageCandidates.length === 1) {
    return unresolvedPageCandidates[0];
  }

  if (unresolvedPageCandidates.length > 1) {
    return undefined;
  }

  if (nonBlockCandidates.length === 1) {
    return nonBlockCandidates[0];
  }

  return undefined;
};

const removeFirstValue = <T>(
  values: readonly T[],
  valueToRemove: T,
): readonly T[] =>
  values.reduce<{
    readonly values: readonly T[];
    readonly removed: boolean;
  }>(
    (accumulator, value) => {
      if (!accumulator.removed && value === valueToRemove) {
        return {
          values: accumulator.values,
          removed: true,
        };
      }

      return {
        values: [...accumulator.values, value],
        removed: accumulator.removed,
      };
    },
    {
      values: [],
      removed: false,
    },
  ).values;
