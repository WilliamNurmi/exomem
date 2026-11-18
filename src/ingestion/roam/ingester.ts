import { readFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';

import { getSourceDefinition } from '../../sources/registry';
import {
  createEstimatedTokenCounter,
  ESTIMATED_TOKEN_COUNTER_STAMP,
} from '../chunking';
import { IngestionRunContext, SourceIngestor } from '../core/types';
import {
  createVectorizationFromConfig,
  validateVectorizationBackendConfig,
} from '../vectorization';

import { discoverRoamExportPath } from './discovery';
import {
  createRoamChunkLayers,
  hasRoamRenderedChunkLayers,
  shouldBuildRoamBlockRenderedViews,
  shouldBuildRoamPageOutlineRendered,
  shouldBuildRoamPageRenderedSections,
  validateRoamChunkLayers,
} from './layers';
import { parseRoamGraph } from './parse';
import { persistRoamGraph } from './persistence';
import { renderRoamViews } from './render';
import { deriveRoamGraphRelations } from './transform';
import { RoamIngestionConfig, RoamValidationWarning } from './types';
import { parseRoamExportJson, validateRoamExportShape } from './validation';

export const ROAM_DERIVATION = {
  parserVersion: 'roam_parser_v1',
  rendererVersion: 'roam_renderer_v1',
  chunking: {
    ...ESTIMATED_TOKEN_COUNTER_STAMP,
    chunkingVersion: 'roam_chunking_v1',
    layers: createRoamChunkLayers(),
    forceRenderAllBlocks: false,
    maxEmbedDepth: 10,
    maxExpandedNodes: 10_000,
    maxOutputChars: 100_000,
  },
} as const;

const ROAM_SOURCE = getSourceDefinition('roam_research');

export const roamIngestor: SourceIngestor<RoamIngestionConfig> = {
  sourceKey: ROAM_SOURCE.key,
  sourceName: ROAM_SOURCE.displayName,
  sourceCategoryKey: ROAM_SOURCE.categoryKey,
  sourceDescription: ROAM_SOURCE.description,
  ingesterKey: 'roam_json_bulk',
  ingesterVersion: '0.1.0',
  run: runRoamIngestion,
};

export async function runRoamIngestion(
  context: IngestionRunContext,
  config: RoamIngestionConfig,
): Promise<{ readonly metrics: Record<string, unknown> }> {
  validateRoamIngestionConfig(config);
  const ingestionStartedAtMs = performance.now();

  writeProgress('Discovering Roam export JSON file...');
  const discoverExportStartedAtMs = performance.now();
  const exportPath = await discoverRoamExportPath({
    sourceDirectoryPath: config.sourceDirectoryPath,
    exportFilePath: config.exportFilePath,
    fileNameContains: config.fileNameContains,
  });
  const discoverExportMs = performance.now() - discoverExportStartedAtMs;

  writeProgress(`Reading Roam export from ${exportPath}...`);
  const readExportStartedAtMs = performance.now();
  const exportRawJson = await readFile(exportPath, 'utf8');
  const readExportMs = performance.now() - readExportStartedAtMs;
  const validateExportStartedAtMs = performance.now();
  const parsedJson = parseRoamExportJson(exportRawJson, exportPath);
  const validatedPages = validateRoamExportShape(parsedJson, exportPath);
  const validateExportMs = performance.now() - validateExportStartedAtMs;

  writeProgress(
    `Validated Roam export shape: pages=${validatedPages.length}. Parsing graph...`,
  );
  const parseGraphStartedAtMs = performance.now();
  const parsedGraph = parseRoamGraph(validatedPages, {
    pageLimit: config.pageLimit,
    blockLimit: config.blockLimit,
  });
  const parseGraphMs = performance.now() - parseGraphStartedAtMs;
  const deriveRelationsStartedAtMs = performance.now();
  const derivedGraph = deriveRoamGraphRelations({
    pages: parsedGraph.pages,
    blocks: parsedGraph.blocks,
  });
  const deriveRelationsMs = performance.now() - deriveRelationsStartedAtMs;
  const renderViewsStartedAtMs = performance.now();
  const renderedViews = hasRoamRenderedChunkLayers(config.chunking.layers)
    ? renderRoamViews({
        pages: parsedGraph.pages,
        blocks: parsedGraph.blocks,
        constraints: {
          maxEmbedDepth: config.chunking.maxEmbedDepth,
          maxExpandedNodes: config.chunking.maxExpandedNodes,
          maxOutputChars: config.chunking.maxOutputChars,
        },
        forceRenderAllBlocks: config.chunking.forceRenderAllBlocks,
        includeBlockRenderedViews: shouldBuildRoamBlockRenderedViews(
          config.chunking.layers,
        ),
        includePageRenderedSections: shouldBuildRoamPageRenderedSections(
          config.chunking.layers,
        ),
        includePageOutlineRendered: shouldBuildRoamPageOutlineRendered(
          config.chunking.layers,
        ),
      })
    : {
        blockViews: [],
        pageSections: [],
        pageOutlines: [],
        warnings: [],
      };
  const renderViewsMs = performance.now() - renderViewsStartedAtMs;
  const allWarnings = [
    ...parsedGraph.warnings,
    ...derivedGraph.warnings,
    ...renderedViews.warnings,
  ];

  const vectorizationSetupStartedAtMs = performance.now();
  const vectorization = createVectorizationFromConfig(config.vectorization.backend);
  const tokenCounter = createEstimatedTokenCounter();
  const vectorizationSetupMs = performance.now() - vectorizationSetupStartedAtMs;

  writeProgress(
    `Persisting Roam canonical graph (pages=${parsedGraph.pages.length}, blocks=${parsedGraph.blocks.length}, relations=${derivedGraph.relations.length})...`,
  );
  const persistGraphStartedAtMs = performance.now();
  const persistenceMetrics = await persistRoamGraph(
    {
      prisma: context.prisma,
      sourceId: context.sourceId,
      importBatchId: context.importBatchId,
      ingestionRunId: context.ingestionRunId,
      batchSize: config.batchSize,
      parserVersion: config.parserVersion,
      rendererVersion: config.rendererVersion,
      chunkingVersion: config.chunking.chunkingVersion,
      chunkLayers: config.chunking.layers,
      tokenCounterKey: tokenCounter.key,
      vectorizationVersion: config.vectorization.vectorizationVersion,
      embeddingModelKey: config.vectorization.backend.modelKey,
      chunkRefreshMode: config.chunkRefreshMode,
      tokenCounter,
      vectorizationService: vectorization.service,
      dryRun: context.options.dryRun,
      writeProgress,
    },
    {
      exportPath,
      exportRawJson,
      pages: parsedGraph.pages,
      blocks: parsedGraph.blocks,
      derivedGraph,
      renderedViews,
    },
  );
  const persistGraphMs = performance.now() - persistGraphStartedAtMs;
  const totalMs = performance.now() - ingestionStartedAtMs;
  const profileTimingsMs = {
    discoverExportMs,
    readExportMs,
    validateExportMs,
    parseGraphMs,
    deriveRelationsMs,
    renderViewsMs,
    vectorizationSetupMs,
    persistGraphMs,
    totalMs,
  };

  if (config.profile) {
    writeProgress(
      `Profile: discover_export_ms=${discoverExportMs.toFixed(
        0,
      )} read_export_ms=${readExportMs.toFixed(
        0,
      )} validate_export_ms=${validateExportMs.toFixed(
        0,
      )} parse_graph_ms=${parseGraphMs.toFixed(
        0,
      )} derive_relations_ms=${deriveRelationsMs.toFixed(
        0,
      )} render_views_ms=${renderViewsMs.toFixed(
        0,
      )} vectorization_setup_ms=${vectorizationSetupMs.toFixed(
        0,
      )} persist_graph_ms=${persistGraphMs.toFixed(0)} total_ms=${totalMs.toFixed(
        0,
      )}`,
    );
  }

  return {
    metrics: {
      exportPath,
      pageCount: persistenceMetrics.pageCount,
      blockCount: persistenceMetrics.blockCount,
      placeholderCount: persistenceMetrics.placeholderCount,
      relationCount: persistenceMetrics.relationCount,
      unresolvedReferenceCount: persistenceMetrics.unresolvedReferenceCount,
      createdOrUpdatedVersionCount: persistenceMetrics.createdOrUpdatedVersionCount,
      staleRecordCount: persistenceMetrics.staleRecordCount,
      chunkCount: persistenceMetrics.chunkCount,
      embeddingCount: persistenceMetrics.embeddingCount,
      syncPlan: persistenceMetrics.syncPlan,
      chunkProfileSnapshot: persistenceMetrics.chunkProfileSnapshot,
      warningCount: allWarnings.length,
      warnings: summarizeWarnings(allWarnings),
      ...(config.profile
        ? {
            profileTimingsMs,
          }
        : {}),
      config: {
        ...config,
        vectorization: {
          ...config.vectorization,
          backend: {
            ...config.vectorization.backend,
            apiKey:
              config.vectorization.backend.apiKey === undefined
                ? undefined
                : '[redacted]',
          },
        },
      },
    },
  };
}

const validateRoamIngestionConfig = (config: RoamIngestionConfig): void => {
  if (config.batchSize <= 0) {
    throw new Error('batchSize must be greater than zero.');
  }

  if (config.parserVersion.trim().length === 0) {
    throw new Error('parserVersion must not be empty.');
  }

  if (config.rendererVersion.trim().length === 0) {
    throw new Error('rendererVersion must not be empty.');
  }

  if (config.chunking.chunkingVersion.trim().length === 0) {
    throw new Error('chunking.chunkingVersion must not be empty.');
  }

  if (config.chunking.layers.length === 0) {
    throw new Error('chunking.layers must contain at least one layer.');
  }

  validateRoamChunkLayers(config.chunking.layers);

  if (config.chunking.maxEmbedDepth < 0) {
    throw new Error('chunking.maxEmbedDepth must be zero or greater.');
  }

  if (config.chunking.maxExpandedNodes <= 0) {
    throw new Error('chunking.maxExpandedNodes must be greater than zero.');
  }

  if (config.chunking.maxOutputChars <= 0) {
    throw new Error('chunking.maxOutputChars must be greater than zero.');
  }

  if (
    config.pageLimit !== undefined &&
    (!Number.isInteger(config.pageLimit) || config.pageLimit <= 0)
  ) {
    throw new Error('pageLimit must be a positive integer when provided.');
  }

  if (
    config.blockLimit !== undefined &&
    (!Number.isInteger(config.blockLimit) || config.blockLimit <= 0)
  ) {
    throw new Error('blockLimit must be a positive integer when provided.');
  }

  if (config.vectorization.vectorizationVersion.trim().length === 0) {
    throw new Error('vectorization.vectorizationVersion must not be empty.');
  }

  validateVectorizationBackendConfig(config.vectorization.backend);
};

const summarizeWarnings = (
  warnings: readonly RoamValidationWarning[],
): Readonly<Record<string, number>> =>
  warnings.reduce<Readonly<Record<string, number>>>(
    (accumulator, warning) => ({
      ...accumulator,
      [warning.code]: (accumulator[warning.code] ?? 0) + 1,
    }),
    {},
  );

const writeProgress = (message: string): void => {
  process.stdout.write(`${message}\n`);
};
