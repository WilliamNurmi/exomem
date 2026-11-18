import {
  ChunkLayerConfig,
  ChunkProfile,
  MESSENGER_WINDOW_PROFILES,
  ShortFinalChunkStrategy,
  validateWindowProfileDefinitions,
} from '../chunking';
import { buildSingleTextWindowUnits } from '../chunking/adapters/single-text';

import {
  ObsidianBlockAnchor,
  ObsidianPageSectionLineDraft,
  ObsidianRenderedViews,
  ParsedObsidianNote,
} from './types';
import {
  OBSIDIAN_BLOCK_RECORD_TYPE_KEY,
  OBSIDIAN_PAGE_RECORD_TYPE_KEY,
  obsidianRecordIdentityKey,
} from './identity';

export const OBSIDIAN_BLOCK_CANONICAL_LAYER_KEY = 'block_canonical';
export const OBSIDIAN_BLOCK_RENDERED_LAYER_KEY = 'block_rendered';
export const OBSIDIAN_PAGE_RENDERED_SECTION_LAYER_KEY = 'page_rendered_section';
export const OBSIDIAN_PAGE_OUTLINE_RENDERED_LAYER_KEY = 'page_outline_rendered';

export const OBSIDIAN_SUPPORTED_CHUNK_LAYER_KEYS = [
  OBSIDIAN_BLOCK_CANONICAL_LAYER_KEY,
  OBSIDIAN_BLOCK_RENDERED_LAYER_KEY,
  OBSIDIAN_PAGE_RENDERED_SECTION_LAYER_KEY,
  OBSIDIAN_PAGE_OUTLINE_RENDERED_LAYER_KEY,
] as const;

export type ObsidianChunkLayerKey = (typeof OBSIDIAN_SUPPORTED_CHUNK_LAYER_KEYS)[number];

export const OBSIDIAN_DEFAULT_CHUNK_LAYER_KEYS = [
  OBSIDIAN_PAGE_RENDERED_SECTION_LAYER_KEY,
  OBSIDIAN_PAGE_OUTLINE_RENDERED_LAYER_KEY,
] as const satisfies readonly ObsidianChunkLayerKey[];

export const OBSIDIAN_WINDOW_PROFILES: readonly ChunkProfile[] = MESSENGER_WINDOW_PROFILES;
export const OBSIDIAN_SHORT_FINAL_CHUNK_STRATEGY: ShortFinalChunkStrategy = 'merge_previous';

export interface ObsidianChunkDraftUnit {
  readonly ownerRecordVersionId?: string;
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

export interface ObsidianChunkCleanupScope {
  readonly chunkTypeKey: ObsidianChunkLayerKey;
  readonly recordVersionIds: readonly string[];
}

export interface ObsidianChunkDraftBundle {
  readonly cleanupScopes: readonly ObsidianChunkCleanupScope[];
  readonly unitsByLayerKey: Readonly<
    Record<ObsidianChunkLayerKey, readonly ObsidianChunkDraftUnit[]>
  >;
}

interface ObsidianChunkLayerBuildContext {
  readonly notes: readonly ParsedObsidianNote[];
  readonly blocks: readonly ObsidianBlockAnchor[];
  readonly renderedViews: ObsidianRenderedViews;
  readonly activeVersionByRecordIdentity: Readonly<
    Record<string, { readonly versionId: string } | undefined>
  >;
  readonly blockByExternalId: Readonly<Record<string, ObsidianBlockAnchor | undefined>>;
  readonly noteOrderIndex: Readonly<Record<string, number>>;
  readonly blockScopeRecordVersionIds: readonly string[];
  readonly pageScopeRecordVersionIds: readonly string[];
  readonly maxUnitCharacters: number;
}

interface ObsidianChunkLayerDefinition {
  readonly layerKey: ObsidianChunkLayerKey;
  readonly selectCleanupScopeRecordVersionIds: (
    context: ObsidianChunkLayerBuildContext
  ) => readonly string[];
  readonly buildUnits: (
    context: ObsidianChunkLayerBuildContext
  ) => readonly ObsidianChunkDraftUnit[];
}

const OBSIDIAN_LAYER_DEFINITIONS = [
  {
    layerKey: OBSIDIAN_BLOCK_CANONICAL_LAYER_KEY,
    selectCleanupScopeRecordVersionIds: (context: ObsidianChunkLayerBuildContext) =>
      context.blockScopeRecordVersionIds,
    buildUnits: (context: ObsidianChunkLayerBuildContext) =>
      context.blocks
        .filter((block) => block.text.trim().length > 0)
        .flatMap((block) => {
          const activeVersion =
            context.activeVersionByRecordIdentity[
              obsidianRecordIdentityKey({
                recordTypeKey: OBSIDIAN_BLOCK_RECORD_TYPE_KEY,
                externalId: block.externalId,
              })
            ];

          if (activeVersion === undefined) {
            return [];
          }

          const unitPrefix = `obsidian:block:${block.externalId}:canonical`;
          const sourceUnits = buildSingleTextWindowUnits({
            sourceRecordVersionId: activeVersion.versionId,
            unitKeyPrefix: unitPrefix,
            text: block.text,
            maxUnitCharacters: context.maxUnitCharacters,
            metadata: {
              block_external_id: block.externalId,
              anchor_id: block.anchorId,
              source_path: block.pagePath,
              view: OBSIDIAN_BLOCK_CANONICAL_LAYER_KEY,
            },
          });

          return sourceUnits.map((unit) => ({
            ownerRecordVersionId: activeVersion.versionId,
            windowGroupKey: unitPrefix,
            windowGroupOrder: block.siblingIndex,
            unitKey: unit.unitKey,
            unitOrder: unit.unitIndex,
            sourceRecordVersionId: unit.sourceRecordVersionId,
            text: unit.text,
            charStart: unit.charStart,
            charEnd: unit.charEnd,
            metadata: {
              block_external_id: block.externalId,
              anchor_id: block.anchorId,
              source_path: block.pagePath,
              view: OBSIDIAN_BLOCK_CANONICAL_LAYER_KEY,
              ...(unit.metadata ?? {}),
            },
          }));
        }),
  },
  {
    layerKey: OBSIDIAN_BLOCK_RENDERED_LAYER_KEY,
    selectCleanupScopeRecordVersionIds: (context: ObsidianChunkLayerBuildContext) =>
      context.blockScopeRecordVersionIds,
    buildUnits: (context: ObsidianChunkLayerBuildContext) =>
      context.renderedViews.blockViews
        .filter((view) => view.shouldPersistRendered)
        .filter((view) => view.renderedText.trim().length > 0)
        .flatMap((view) => {
          const activeVersion =
            context.activeVersionByRecordIdentity[
              obsidianRecordIdentityKey({
                recordTypeKey: OBSIDIAN_BLOCK_RECORD_TYPE_KEY,
                externalId: view.blockExternalId,
              })
            ];

          if (activeVersion === undefined) {
            return [];
          }

          const unitPrefix = `obsidian:block:${view.blockExternalId}:rendered`;
          const sourceUnits = buildSingleTextWindowUnits({
            sourceRecordVersionId: activeVersion.versionId,
            unitKeyPrefix: unitPrefix,
            text: view.renderedText,
            maxUnitCharacters: context.maxUnitCharacters,
            metadata: {
              block_external_id: view.blockExternalId,
              view: OBSIDIAN_BLOCK_RENDERED_LAYER_KEY,
              ...view.metadata,
            },
          });

          return sourceUnits.map((unit) => ({
            ownerRecordVersionId: activeVersion.versionId,
            windowGroupKey: unitPrefix,
            windowGroupOrder:
              context.blockByExternalId[view.blockExternalId]?.siblingIndex ??
              Number.MAX_SAFE_INTEGER,
            unitKey: unit.unitKey,
            unitOrder: unit.unitIndex,
            sourceRecordVersionId: unit.sourceRecordVersionId,
            text: unit.text,
            charStart: unit.charStart,
            charEnd: unit.charEnd,
            metadata: {
              block_external_id: view.blockExternalId,
              view: OBSIDIAN_BLOCK_RENDERED_LAYER_KEY,
              ...(unit.metadata ?? {}),
            },
          }));
        }),
  },
  {
    layerKey: OBSIDIAN_PAGE_RENDERED_SECTION_LAYER_KEY,
    selectCleanupScopeRecordVersionIds: (context: ObsidianChunkLayerBuildContext) =>
      context.pageScopeRecordVersionIds,
    buildUnits: (context: ObsidianChunkLayerBuildContext) =>
      context.renderedViews.pageSections.flatMap((section) => {
        const ownerVersion =
          context.activeVersionByRecordIdentity[
            obsidianRecordIdentityKey({
              recordTypeKey: OBSIDIAN_PAGE_RECORD_TYPE_KEY,
              externalId: section.pageExternalId,
            })
          ];

        if (ownerVersion === undefined) {
          return [];
        }

        return section.lines
          .filter((line) => line.text.trim().length > 0)
          .map((line) => {
            const sourceRecordVersionId =
              line.sourceBlockExternalId === undefined
                ? ownerVersion.versionId
                : (context.activeVersionByRecordIdentity[
                    obsidianRecordIdentityKey({
                      recordTypeKey: OBSIDIAN_BLOCK_RECORD_TYPE_KEY,
                      externalId: line.sourceBlockExternalId,
                    })
                  ]?.versionId ?? ownerVersion.versionId);

            return {
              ownerRecordVersionId: ownerVersion.versionId,
              windowGroupKey: `obsidian:page:${section.pageExternalId}:rendered`,
              windowGroupOrder: 0,
              unitKey: line.lineKey,
              unitOrder: resolvePageLineUnitOrder(section.sectionIndex, line),
              sourceRecordVersionId,
              text: line.text,
              metadata: {
                page_external_id: section.pageExternalId,
                section_key: section.sectionKey,
                section_index: section.sectionIndex,
                line_key: line.lineKey,
                line_index: line.lineIndex,
                line_depth: line.depth,
                source_block_external_id: line.sourceBlockExternalId ?? null,
                view: OBSIDIAN_PAGE_RENDERED_SECTION_LAYER_KEY,
                ...section.metadata,
                ...line.metadata,
              },
            };
          });
      }),
  },
  {
    layerKey: OBSIDIAN_PAGE_OUTLINE_RENDERED_LAYER_KEY,
    selectCleanupScopeRecordVersionIds: (context: ObsidianChunkLayerBuildContext) =>
      context.pageScopeRecordVersionIds,
    buildUnits: (context: ObsidianChunkLayerBuildContext) =>
      context.renderedViews.pageOutlines.flatMap((outline) => {
        const ownerVersion =
          context.activeVersionByRecordIdentity[
            obsidianRecordIdentityKey({
              recordTypeKey: OBSIDIAN_PAGE_RECORD_TYPE_KEY,
              externalId: outline.pageExternalId,
            })
          ];

        if (ownerVersion === undefined) {
          return [];
        }

        return outline.lines
          .filter((line) => line.text.trim().length > 0)
          .map((line) => {
            const sourceRecordVersionId =
              line.sourceBlockExternalId === undefined
                ? ownerVersion.versionId
                : (context.activeVersionByRecordIdentity[
                    obsidianRecordIdentityKey({
                      recordTypeKey: OBSIDIAN_BLOCK_RECORD_TYPE_KEY,
                      externalId: line.sourceBlockExternalId,
                    })
                  ]?.versionId ?? ownerVersion.versionId);

            return {
              ownerRecordVersionId: ownerVersion.versionId,
              windowGroupKey: `obsidian:page:${outline.pageExternalId}:outline`,
              windowGroupOrder:
                context.noteOrderIndex[outline.pageExternalId] ?? Number.MAX_SAFE_INTEGER,
              unitKey: line.lineKey,
              unitOrder: line.lineIndex,
              sourceRecordVersionId,
              text: line.text,
              metadata: {
                page_external_id: outline.pageExternalId,
                outline_key: outline.outlineKey,
                line_key: line.lineKey,
                line_index: line.lineIndex,
                line_depth: line.depth,
                source_block_external_id: line.sourceBlockExternalId ?? null,
                view: OBSIDIAN_PAGE_OUTLINE_RENDERED_LAYER_KEY,
                ...outline.metadata,
                ...line.metadata,
              },
            };
          });
      }),
  },
] as const satisfies readonly ObsidianChunkLayerDefinition[];

const OBSIDIAN_LAYER_DEFINITION_BY_KEY = OBSIDIAN_LAYER_DEFINITIONS.reduce<
  Readonly<Record<ObsidianChunkLayerKey, ObsidianChunkLayerDefinition>>
>(
  (accumulator, definition) => ({
    ...accumulator,
    [definition.layerKey]: definition,
  }),
  {} as Record<ObsidianChunkLayerKey, ObsidianChunkLayerDefinition>
);

export const createObsidianChunkLayers = (
  enabledLayerKeys: readonly ObsidianChunkLayerKey[] = OBSIDIAN_DEFAULT_CHUNK_LAYER_KEYS,
  windowProfiles: readonly ChunkProfile[] = OBSIDIAN_WINDOW_PROFILES
): readonly ChunkLayerConfig[] => {
  validateWindowProfileDefinitions(windowProfiles, 'obsidian chunk profiles');

  return normalizeLayerKeySelection(enabledLayerKeys).map((layerKey) => ({
    layerKey,
    mode: 'windowed',
    profiles: windowProfiles,
    shortFinalChunkStrategy: OBSIDIAN_SHORT_FINAL_CHUNK_STRATEGY,
  }));
};

export const hasObsidianRenderedChunkLayers = (layers: readonly ChunkLayerConfig[]): boolean =>
  layers.some(
    (layer) =>
      layer.layerKey === OBSIDIAN_BLOCK_RENDERED_LAYER_KEY ||
      layer.layerKey === OBSIDIAN_PAGE_RENDERED_SECTION_LAYER_KEY ||
      layer.layerKey === OBSIDIAN_PAGE_OUTLINE_RENDERED_LAYER_KEY
  );

export const shouldBuildObsidianBlockRenderedViews = (
  layers: readonly ChunkLayerConfig[]
): boolean => layers.some((layer) => layer.layerKey === OBSIDIAN_BLOCK_RENDERED_LAYER_KEY);

export const shouldBuildObsidianPageRenderedSections = (
  layers: readonly ChunkLayerConfig[]
): boolean => layers.some((layer) => layer.layerKey === OBSIDIAN_PAGE_RENDERED_SECTION_LAYER_KEY);

export const shouldBuildObsidianPageOutlineRendered = (
  layers: readonly ChunkLayerConfig[]
): boolean => layers.some((layer) => layer.layerKey === OBSIDIAN_PAGE_OUTLINE_RENDERED_LAYER_KEY);

export const validateObsidianChunkLayers = (layers: readonly ChunkLayerConfig[]): void => {
  if (layers.length === 0) {
    throw new Error('chunking.layers must contain at least one layer.');
  }

  const unknownLayerKey = layers.find((layer) => !isObsidianChunkLayerKey(layer.layerKey));

  if (unknownLayerKey !== undefined) {
    throw new Error(
      `Unsupported Obsidian chunk layer key "${unknownLayerKey.layerKey}". Supported values: ${formatSupportedLayerKeys()}.`
    );
  }

  const nonWindowLayer = layers.find((layer) => layer.mode !== 'windowed');

  if (nonWindowLayer !== undefined) {
    throw new Error(`Obsidian chunk layer "${nonWindowLayer.layerKey}" must use mode=windowed.`);
  }

  const duplicateLayerKey = findDuplicate(layers.map((layer) => layer.layerKey));

  if (duplicateLayerKey !== undefined) {
    throw new Error(`Duplicate chunking layer key "${duplicateLayerKey}" found.`);
  }

  layers.forEach((layer) => {
    if (layer.mode === 'windowed') {
      validateWindowProfileDefinitions(
        layer.profiles,
        `Obsidian layer "${layer.layerKey}" profiles`
      );
    }
  });
};

export const buildObsidianChunkDraftBundle = (input: {
  readonly notes: readonly ParsedObsidianNote[];
  readonly renderedViews: ObsidianRenderedViews;
  readonly activeVersionByRecordIdentity: Readonly<
    Record<string, { readonly versionId: string } | undefined>
  >;
  readonly chunkLayers: readonly ChunkLayerConfig[];
}): ObsidianChunkDraftBundle => {
  validateObsidianChunkLayers(input.chunkLayers);
  const selectedLayerKeys = normalizeLayerKeySelection(
    input.chunkLayers.map((layer) => layer.layerKey as ObsidianChunkLayerKey)
  );
  const selectedDefinitions = selectedLayerKeys.map(
    (layerKey) => OBSIDIAN_LAYER_DEFINITION_BY_KEY[layerKey]
  );
  const blocks = input.notes.flatMap((note) => note.blocks);
  const blockByExternalId = blocks.reduce<
    Readonly<Record<string, ObsidianBlockAnchor | undefined>>
  >(
    (accumulator, block) => ({
      ...accumulator,
      [block.externalId]: block,
    }),
    {}
  );
  const noteOrderIndex = input.notes.reduce<Readonly<Record<string, number>>>(
    (accumulator, note, index) => ({
      ...accumulator,
      [note.externalId]: index,
    }),
    {}
  );
  const blockScopeRecordVersionIds = uniqueValues(
    blocks.flatMap((block) => {
      const activeVersion =
        input.activeVersionByRecordIdentity[
          obsidianRecordIdentityKey({
            recordTypeKey: OBSIDIAN_BLOCK_RECORD_TYPE_KEY,
            externalId: block.externalId,
          })
        ];

      return activeVersion === undefined ? [] : [activeVersion.versionId];
    })
  );
  const pageScopeRecordVersionIds = uniqueValues(
    input.notes.flatMap((note) => {
      const activeVersion =
        input.activeVersionByRecordIdentity[
          obsidianRecordIdentityKey({
            recordTypeKey: OBSIDIAN_PAGE_RECORD_TYPE_KEY,
            externalId: note.externalId,
          })
        ];

      return activeVersion === undefined ? [] : [activeVersion.versionId];
    })
  );
  const context: ObsidianChunkLayerBuildContext = {
    notes: input.notes,
    blocks,
    renderedViews: input.renderedViews,
    activeVersionByRecordIdentity: input.activeVersionByRecordIdentity,
    blockByExternalId,
    noteOrderIndex,
    blockScopeRecordVersionIds,
    pageScopeRecordVersionIds,
    maxUnitCharacters: resolveMaxUnitCharacters(input.chunkLayers),
  };

  return {
    cleanupScopes: OBSIDIAN_SUPPORTED_CHUNK_LAYER_KEYS.map((layerKey) => {
      const definition = OBSIDIAN_LAYER_DEFINITION_BY_KEY[layerKey];

      return {
        chunkTypeKey: definition.layerKey,
        recordVersionIds: definition.selectCleanupScopeRecordVersionIds(context),
      };
    }),
    unitsByLayerKey: selectedDefinitions.reduce<
      Readonly<Record<ObsidianChunkLayerKey, readonly ObsidianChunkDraftUnit[]>>
    >(
      (accumulator, definition) => ({
        ...accumulator,
        [definition.layerKey]: definition.buildUnits(context),
      }),
      createEmptyUnitsByLayerKey()
    ),
  };
};

export const isObsidianChunkLayerKey = (value: string): value is ObsidianChunkLayerKey =>
  OBSIDIAN_SUPPORTED_CHUNK_LAYER_KEYS.includes(value as ObsidianChunkLayerKey);

const resolveMaxUnitCharacters = (layers: readonly ChunkLayerConfig[]): number => {
  const targetTokenCounts = layers.flatMap((layer) =>
    layer.mode === 'windowed' ? layer.profiles.map((profile) => profile.targetTokenCount) : []
  );
  const minimumTargetTokenCount =
    targetTokenCounts.length === 0 ? 200 : Math.min(...targetTokenCounts);

  return Math.max(240, Math.min(3200, minimumTargetTokenCount * 7));
};

const resolvePageLineUnitOrder = (
  sectionIndex: number,
  line: ObsidianPageSectionLineDraft
): number => {
  const lineNumber = line.metadata.line_number;

  return typeof lineNumber === 'number' && Number.isInteger(lineNumber)
    ? lineNumber
    : sectionIndex * 1_000_000 + line.lineIndex;
};

const createEmptyUnitsByLayerKey = (): Readonly<
  Record<ObsidianChunkLayerKey, readonly ObsidianChunkDraftUnit[]>
> =>
  OBSIDIAN_SUPPORTED_CHUNK_LAYER_KEYS.reduce<
    Readonly<Record<ObsidianChunkLayerKey, readonly ObsidianChunkDraftUnit[]>>
  >(
    (accumulator, layerKey) => ({
      ...accumulator,
      [layerKey]: [],
    }),
    {} as Record<ObsidianChunkLayerKey, readonly ObsidianChunkDraftUnit[]>
  );

const normalizeLayerKeySelection = (
  layerKeys: readonly ObsidianChunkLayerKey[]
): readonly ObsidianChunkLayerKey[] => {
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

const formatSupportedLayerKeys = (): string => OBSIDIAN_SUPPORTED_CHUNK_LAYER_KEYS.join(', ');

const uniqueValues = <T>(values: readonly T[]): readonly T[] =>
  values.reduce<readonly T[]>(
    (accumulator, value) => (accumulator.includes(value) ? accumulator : [...accumulator, value]),
    []
  );
