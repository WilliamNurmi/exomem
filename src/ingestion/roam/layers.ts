import {
  ChunkLayerConfig,
  ChunkProfile,
  ROAM_WINDOW_PROFILES,
  validateWindowProfileDefinitions,
} from '../chunking';
import { buildSingleTextWindowUnits } from '../chunking/adapters/single-text';

import { ParsedRoamBlock, ParsedRoamPage, RoamRenderedViews } from './types';

export const ROAM_BLOCK_CANONICAL_LAYER_KEY = 'block_canonical';
export const ROAM_BLOCK_RENDERED_LAYER_KEY = 'block_rendered';
export const ROAM_PAGE_RENDERED_SECTION_LAYER_KEY = 'page_rendered_section';
export const ROAM_PAGE_OUTLINE_RENDERED_LAYER_KEY = 'page_outline_rendered';

export const ROAM_SUPPORTED_CHUNK_LAYER_KEYS = [
  ROAM_BLOCK_CANONICAL_LAYER_KEY,
  ROAM_BLOCK_RENDERED_LAYER_KEY,
  ROAM_PAGE_RENDERED_SECTION_LAYER_KEY,
  ROAM_PAGE_OUTLINE_RENDERED_LAYER_KEY,
] as const;

export type RoamChunkLayerKey = (typeof ROAM_SUPPORTED_CHUNK_LAYER_KEYS)[number];

export const ROAM_DEFAULT_CHUNK_LAYER_KEYS = [
  ROAM_PAGE_RENDERED_SECTION_LAYER_KEY,
  ROAM_PAGE_OUTLINE_RENDERED_LAYER_KEY,
] as const satisfies readonly RoamChunkLayerKey[];

export interface RoamChunkDraftUnit {
  readonly ownerRecordVersionId?: string;
  readonly recordVersionId?: string;
  readonly windowGroupKey?: string;
  readonly windowGroupOrder?: number;
  readonly unitKey: string;
  readonly unitOrder: number;
  readonly sourceRecordVersionId?: string;
  readonly text: string;
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: number;
  readonly endMs?: number;
  readonly metadata: Record<string, unknown>;
}

export interface RoamChunkCleanupScope {
  readonly chunkTypeKey: RoamChunkLayerKey;
  readonly recordVersionIds: readonly string[];
}

export interface RoamChunkDraftBundle {
  readonly cleanupScopes: readonly RoamChunkCleanupScope[];
  readonly unitsByLayerKey: Readonly<
    Record<RoamChunkLayerKey, readonly RoamChunkDraftUnit[]>
  >;
}

interface RoamChunkLayerBuildContext {
  readonly pages: readonly ParsedRoamPage[];
  readonly blocks: readonly ParsedRoamBlock[];
  readonly renderedViews: RoamRenderedViews;
  readonly activeVersionByUid: Readonly<
    Record<string, { readonly versionId: string } | undefined>
  >;
  readonly blockByUid: Readonly<Record<string, ParsedRoamBlock | undefined>>;
  readonly blockOutlineIndexByUid: Readonly<Record<string, number>>;
  readonly pageOrderIndex: Readonly<Record<string, number>>;
  readonly blockScopeRecordVersionIds: readonly string[];
  readonly pageScopeRecordVersionIds: readonly string[];
  readonly maxUnitCharacters: number;
}

interface RoamChunkLayerDefinition {
  readonly layerKey: RoamChunkLayerKey;
  readonly selectCleanupScopeRecordVersionIds: (
    context: RoamChunkLayerBuildContext,
  ) => readonly string[];
  readonly buildUnits: (
    context: RoamChunkLayerBuildContext,
  ) => readonly RoamChunkDraftUnit[];
}

const ROAM_LAYER_DEFINITIONS = [
  {
    layerKey: ROAM_BLOCK_CANONICAL_LAYER_KEY,
    selectCleanupScopeRecordVersionIds: (context: RoamChunkLayerBuildContext) =>
      context.blockScopeRecordVersionIds,
    buildUnits: (context: RoamChunkLayerBuildContext) =>
      context.blocks
        .filter((block) => block.textNormalized.trim().length > 0)
        .flatMap((block) => {
          const activeVersion = context.activeVersionByUid[block.uid];

          if (activeVersion === undefined) {
            return [];
          }

          const unitPrefix = `block:${block.uid}:canonical`;
          const sourceUnits = buildSingleTextWindowUnits({
            sourceRecordVersionId: activeVersion.versionId,
            unitKeyPrefix: unitPrefix,
            text: block.textNormalized,
            maxUnitCharacters: context.maxUnitCharacters,
            metadata: {
              block_uid: block.uid,
              view: ROAM_BLOCK_CANONICAL_LAYER_KEY,
            },
          });

          return sourceUnits.map((unit) => ({
            ownerRecordVersionId: activeVersion.versionId,
            windowGroupKey: unitPrefix,
            windowGroupOrder: block.outlineIndex,
            unitKey: unit.unitKey,
            unitOrder: unit.unitIndex,
            sourceRecordVersionId: unit.sourceRecordVersionId,
            text: unit.text,
            charStart: unit.charStart,
            charEnd: unit.charEnd,
            startMs: unit.startMs,
            endMs: unit.endMs,
            metadata: {
              block_uid: block.uid,
              view: ROAM_BLOCK_CANONICAL_LAYER_KEY,
              ...(unit.metadata ?? {}),
            },
          }));
        }),
  },
  {
    layerKey: ROAM_BLOCK_RENDERED_LAYER_KEY,
    selectCleanupScopeRecordVersionIds: (context: RoamChunkLayerBuildContext) =>
      context.blockScopeRecordVersionIds,
    buildUnits: (context: RoamChunkLayerBuildContext) =>
      context.renderedViews.blockViews
        .filter((view) => view.shouldPersistRendered)
        .filter((view) => view.renderedText.trim().length > 0)
        .flatMap((view) => {
          const activeVersion = context.activeVersionByUid[view.blockUid];

          if (activeVersion === undefined) {
            return [];
          }

          const unitPrefix = `block:${view.blockUid}:rendered`;
          const sourceUnits = buildSingleTextWindowUnits({
            sourceRecordVersionId: activeVersion.versionId,
            unitKeyPrefix: unitPrefix,
            text: view.renderedText,
            maxUnitCharacters: context.maxUnitCharacters,
            metadata: {
              block_uid: view.blockUid,
              view: ROAM_BLOCK_RENDERED_LAYER_KEY,
              ...view.metadata,
            },
          });
          const groupOrder =
            context.blockOutlineIndexByUid[view.blockUid] ?? Number.MAX_SAFE_INTEGER;

          return sourceUnits.map((unit) => ({
            ownerRecordVersionId: activeVersion.versionId,
            windowGroupKey: unitPrefix,
            windowGroupOrder: groupOrder,
            unitKey: unit.unitKey,
            unitOrder: unit.unitIndex,
            sourceRecordVersionId: unit.sourceRecordVersionId,
            text: unit.text,
            charStart: unit.charStart,
            charEnd: unit.charEnd,
            startMs: unit.startMs,
            endMs: unit.endMs,
            metadata: {
              block_uid: view.blockUid,
              view: ROAM_BLOCK_RENDERED_LAYER_KEY,
              ...(unit.metadata ?? {}),
            },
          }));
        }),
  },
  {
    layerKey: ROAM_PAGE_RENDERED_SECTION_LAYER_KEY,
    selectCleanupScopeRecordVersionIds: (context: RoamChunkLayerBuildContext) =>
      context.pageScopeRecordVersionIds,
    buildUnits: (context: RoamChunkLayerBuildContext) => {
      const sortedSections = context.renderedViews.pageSections
        .slice()
        .sort(
          (left, right) =>
            (context.pageOrderIndex[left.pageUid] ?? Number.MAX_SAFE_INTEGER) -
              (context.pageOrderIndex[right.pageUid] ?? Number.MAX_SAFE_INTEGER) ||
            left.sectionIndex - right.sectionIndex,
        );

      return sortedSections.flatMap((section) => {
        const ownerVersion = context.activeVersionByUid[section.pageUid];

        if (ownerVersion === undefined) {
          return [];
        }

        const sectionLines =
          section.lines ??
          [
            {
              lineKey: `${section.sectionKey}:legacy_line:0`,
              lineIndex: 0,
              depth: 0,
              sourceBlockUid: section.rootBlockUid ?? section.sourceBlockUid,
              text: section.text,
              metadata: {
                legacy_single_line_fallback: true,
              },
            },
          ];

        return sectionLines
          .filter((line) => line.text.trim().length > 0)
          .map((line) => {
            if (
              line.sourceBlockUid !== undefined &&
              context.blockByUid[line.sourceBlockUid] === undefined
            ) {
              throw new Error(
                `Unknown page section source block uid "${line.sourceBlockUid}".`,
              );
            }

            const sourceRecordVersionId =
              line.sourceBlockUid === undefined
                ? ownerVersion.versionId
                : context.activeVersionByUid[line.sourceBlockUid]?.versionId ??
                  ownerVersion.versionId;

            return {
              ownerRecordVersionId: ownerVersion.versionId,
              windowGroupKey: `page:${section.pageUid}:section:${section.sectionIndex}`,
              windowGroupOrder: section.sectionIndex,
              unitKey: line.lineKey,
              unitOrder: line.lineIndex,
              sourceRecordVersionId,
              text: line.text,
              metadata: {
                page_uid: section.pageUid,
                section_index: section.sectionIndex,
                section_key: section.sectionKey,
                line_key: line.lineKey,
                line_index: line.lineIndex,
                line_depth: line.depth,
                source_block_uid: line.sourceBlockUid ?? null,
                view: ROAM_PAGE_RENDERED_SECTION_LAYER_KEY,
                ...section.metadata,
                ...line.metadata,
              },
            };
          });
      });
    },
  },
  {
    layerKey: ROAM_PAGE_OUTLINE_RENDERED_LAYER_KEY,
    selectCleanupScopeRecordVersionIds: (context: RoamChunkLayerBuildContext) =>
      context.pageScopeRecordVersionIds,
    buildUnits: (context: RoamChunkLayerBuildContext) => {
      const sortedOutlines = context.renderedViews.pageOutlines
        .slice()
        .sort(
          (left, right) =>
            (context.pageOrderIndex[left.pageUid] ?? Number.MAX_SAFE_INTEGER) -
            (context.pageOrderIndex[right.pageUid] ?? Number.MAX_SAFE_INTEGER),
        );

      return sortedOutlines.flatMap((outline) => {
        const ownerVersion = context.activeVersionByUid[outline.pageUid];

        if (ownerVersion === undefined) {
          return [];
        }

        return outline.lines
          .filter((line) => line.text.trim().length > 0)
          .map((line) => {
            if (
              line.sourceBlockUid !== undefined &&
              context.blockByUid[line.sourceBlockUid] === undefined
            ) {
              throw new Error(
                `Unknown page outline source block uid "${line.sourceBlockUid}".`,
              );
            }

            const sourceRecordVersionId =
              line.sourceBlockUid === undefined
                ? ownerVersion.versionId
                : context.activeVersionByUid[line.sourceBlockUid]?.versionId ??
                  ownerVersion.versionId;

            return {
              ownerRecordVersionId: ownerVersion.versionId,
              windowGroupKey: `page:${outline.pageUid}:outline`,
              windowGroupOrder:
                context.pageOrderIndex[outline.pageUid] ?? Number.MAX_SAFE_INTEGER,
              unitKey: line.lineKey,
              unitOrder: line.lineIndex,
              sourceRecordVersionId,
              text: line.text,
              metadata: {
                page_uid: outline.pageUid,
                outline_key: outline.outlineKey,
                line_key: line.lineKey,
                line_index: line.lineIndex,
                line_depth: line.depth,
                source_block_uid: line.sourceBlockUid ?? null,
                view: ROAM_PAGE_OUTLINE_RENDERED_LAYER_KEY,
                ...outline.metadata,
                ...line.metadata,
              },
            };
          });
      });
    },
  },
] as const satisfies readonly RoamChunkLayerDefinition[];

const ROAM_LAYER_DEFINITION_BY_KEY = ROAM_LAYER_DEFINITIONS.reduce<
  Readonly<Record<RoamChunkLayerKey, RoamChunkLayerDefinition>>
>(
  (accumulator, definition) => ({
    ...accumulator,
    [definition.layerKey]: definition,
  }),
  {} as Record<RoamChunkLayerKey, RoamChunkLayerDefinition>,
);

export const createRoamChunkLayers = (
  enabledLayerKeys: readonly RoamChunkLayerKey[] = ROAM_DEFAULT_CHUNK_LAYER_KEYS,
  windowProfiles: readonly ChunkProfile[] = ROAM_WINDOW_PROFILES,
): readonly ChunkLayerConfig[] => {
  validateWindowProfileDefinitions(windowProfiles, 'roam chunk profiles');

  return normalizeLayerKeySelection(enabledLayerKeys).map((layerKey) => ({
    layerKey,
    mode: 'windowed',
    profiles: windowProfiles,
  }));
};

export const hasRoamRenderedChunkLayers = (
  layers: readonly ChunkLayerConfig[],
): boolean =>
  layers.some(
    (layer) =>
      layer.layerKey === ROAM_BLOCK_RENDERED_LAYER_KEY ||
      layer.layerKey === ROAM_PAGE_RENDERED_SECTION_LAYER_KEY ||
      layer.layerKey === ROAM_PAGE_OUTLINE_RENDERED_LAYER_KEY,
  );

export const shouldBuildRoamBlockRenderedViews = (
  layers: readonly ChunkLayerConfig[],
): boolean =>
  layers.some((layer) => layer.layerKey === ROAM_BLOCK_RENDERED_LAYER_KEY);

export const shouldBuildRoamPageRenderedSections = (
  layers: readonly ChunkLayerConfig[],
): boolean =>
  layers.some(
    (layer) => layer.layerKey === ROAM_PAGE_RENDERED_SECTION_LAYER_KEY,
  );

export const shouldBuildRoamPageOutlineRendered = (
  layers: readonly ChunkLayerConfig[],
): boolean =>
  layers.some(
    (layer) => layer.layerKey === ROAM_PAGE_OUTLINE_RENDERED_LAYER_KEY,
  );

export const validateRoamChunkLayers = (
  layers: readonly ChunkLayerConfig[],
): void => {
  if (layers.length === 0) {
    throw new Error('chunking.layers must contain at least one layer.');
  }

  const emptyLayerKey = layers.find((layer) => layer.layerKey.trim().length === 0);

  if (emptyLayerKey !== undefined) {
    throw new Error('chunking layer key must not be empty.');
  }

  const unknownLayerKey = layers.find((layer) => !isRoamChunkLayerKey(layer.layerKey));

  if (unknownLayerKey !== undefined) {
    throw new Error(
      `Unsupported Roam chunk layer key "${unknownLayerKey.layerKey}". Supported values: ${formatSupportedLayerKeys()}.`,
    );
  }

  const nonWindowLayer = layers.find((layer) => layer.mode !== 'windowed');

  if (nonWindowLayer !== undefined) {
    throw new Error(
      `Roam chunk layer "${nonWindowLayer.layerKey}" must use mode=windowed.`,
    );
  }

  const duplicateLayerKey = findDuplicate(layers.map((layer) => layer.layerKey));

  if (duplicateLayerKey !== undefined) {
    throw new Error(`Duplicate chunking layer key "${duplicateLayerKey}" found.`);
  }

  layers.forEach((layer) => {
    if (layer.mode === 'windowed') {
      validateWindowProfileDefinitions(
        layer.profiles,
        `Roam layer "${layer.layerKey}" profiles`,
      );
    }
  });
};

export const buildRoamChunkDraftBundle = (input: {
  readonly pages: readonly ParsedRoamPage[];
  readonly blocks: readonly ParsedRoamBlock[];
  readonly renderedViews: RoamRenderedViews;
  readonly activeVersionByUid: Readonly<
    Record<string, { readonly versionId: string } | undefined>
  >;
  readonly chunkLayers: readonly ChunkLayerConfig[];
}): RoamChunkDraftBundle => {
  validateRoamChunkLayers(input.chunkLayers);
  const selectedLayerKeys = normalizeLayerKeySelection(
    input.chunkLayers.map((layer) => layer.layerKey as RoamChunkLayerKey),
  );
  const selectedDefinitions = selectedLayerKeys.map(
    (layerKey) => ROAM_LAYER_DEFINITION_BY_KEY[layerKey],
  );
  const blockByUid = input.blocks.reduce<
    Readonly<Record<string, ParsedRoamBlock | undefined>>
  >(
    (accumulator, block) => ({
      ...accumulator,
      [block.uid]: block,
    }),
    {},
  );
  const blockOutlineIndexByUid = input.blocks.reduce<Readonly<Record<string, number>>>(
    (accumulator, block) => ({
      ...accumulator,
      [block.uid]: block.outlineIndex,
    }),
    {},
  );
  const pageOrderIndex = input.pages.reduce<Readonly<Record<string, number>>>(
    (accumulator, page, index) => ({
      ...accumulator,
      [page.uid]: index,
    }),
    {},
  );
  const blockScopeRecordVersionIds = uniqueValues(
    input.blocks.flatMap((block) => {
      const activeVersion = input.activeVersionByUid[block.uid];

      return activeVersion === undefined ? [] : [activeVersion.versionId];
    }),
  );
  const pageScopeRecordVersionIds = uniqueValues(
    input.pages.flatMap((page) => {
      const activeVersion = input.activeVersionByUid[page.uid];

      return activeVersion === undefined ? [] : [activeVersion.versionId];
    }),
  );
  const maxUnitCharacters = resolveMaxUnitCharacters(input.chunkLayers);
  const context: RoamChunkLayerBuildContext = {
    pages: input.pages,
    blocks: input.blocks,
    renderedViews: input.renderedViews,
    activeVersionByUid: input.activeVersionByUid,
    blockByUid,
    blockOutlineIndexByUid,
    pageOrderIndex,
    blockScopeRecordVersionIds,
    pageScopeRecordVersionIds,
    maxUnitCharacters,
  };

  return {
    cleanupScopes: ROAM_SUPPORTED_CHUNK_LAYER_KEYS.map((layerKey) => {
      const definition = ROAM_LAYER_DEFINITION_BY_KEY[layerKey];

      return {
        chunkTypeKey: definition.layerKey,
        recordVersionIds: definition.selectCleanupScopeRecordVersionIds(context),
      };
    }),
    unitsByLayerKey: selectedDefinitions.reduce<
      Readonly<Record<RoamChunkLayerKey, readonly RoamChunkDraftUnit[]>>
    >(
      (accumulator, definition) => ({
        ...accumulator,
        [definition.layerKey]: definition.buildUnits(context),
      }),
      createEmptyUnitsByLayerKey(),
    ),
  };
};

export const isRoamChunkLayerKey = (value: string): value is RoamChunkLayerKey =>
  ROAM_SUPPORTED_CHUNK_LAYER_KEYS.includes(value as RoamChunkLayerKey);

const resolveMaxUnitCharacters = (layers: readonly ChunkLayerConfig[]): number => {
  const targetTokenCounts = layers.flatMap((layer) =>
    layer.mode === 'windowed'
      ? layer.profiles.map((profile) => profile.targetTokenCount)
      : [],
  );
  const minimumTargetTokenCount =
    targetTokenCounts.length === 0 ? 200 : Math.min(...targetTokenCounts);

  return Math.max(240, Math.min(3200, minimumTargetTokenCount * 7));
};

const createEmptyUnitsByLayerKey = (): Readonly<
  Record<RoamChunkLayerKey, readonly RoamChunkDraftUnit[]>
> =>
  ROAM_SUPPORTED_CHUNK_LAYER_KEYS.reduce<
    Readonly<Record<RoamChunkLayerKey, readonly RoamChunkDraftUnit[]>>
  >(
    (accumulator, layerKey) => ({
      ...accumulator,
      [layerKey]: [],
    }),
    {} as Record<RoamChunkLayerKey, readonly RoamChunkDraftUnit[]>,
  );

const normalizeLayerKeySelection = (
  layerKeys: readonly RoamChunkLayerKey[],
): readonly RoamChunkLayerKey[] => {
  const duplicateLayerKey = findDuplicate(layerKeys);

  if (duplicateLayerKey !== undefined) {
    throw new Error(`Duplicate chunking layer key "${duplicateLayerKey}" found.`);
  }

  return layerKeys;
};

const findDuplicate = <T>(values: readonly T[]): T | undefined => {
  const seen = new Set<T>();

  return values.find((value) => {
    if (seen.has(value)) {
      return true;
    }

    seen.add(value);

    return false;
  });
};

const formatSupportedLayerKeys = (): string =>
  ROAM_SUPPORTED_CHUNK_LAYER_KEYS.join(', ');

const uniqueValues = <T>(values: readonly T[]): readonly T[] =>
  values.reduce<readonly T[]>(
    (accumulator, value) =>
      accumulator.includes(value) ? accumulator : [...accumulator, value],
    [],
  );
