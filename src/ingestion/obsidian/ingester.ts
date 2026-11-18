import { performance } from 'node:perf_hooks';

import { getSourceDefinition } from '../../sources/registry';
import { createEstimatedTokenCounter, ESTIMATED_TOKEN_COUNTER_STAMP } from '../chunking';
import { IngestionRunContext, SourceIngestor } from '../core/types';
import { NotesExportFormat } from '../notes-exports';
import { sha256Hex } from '../shared/hash';
import {
  createVectorizationFromConfig,
  validateVectorizationBackendConfig,
} from '../vectorization';

import {
  discoverObsidianVault,
  readAttachmentFileMetadata,
  readMarkdownFileGuarded,
} from './discovery';
import {
  createObsidianChunkLayers,
  hasObsidianRenderedChunkLayers,
  shouldBuildObsidianBlockRenderedViews,
  shouldBuildObsidianPageOutlineRendered,
  shouldBuildObsidianPageRenderedSections,
  validateObsidianChunkLayers,
} from './layers';
import { parseObsidianMarkdownFiles } from './parse';
import { assertPersistableObsidianImportScope, persistObsidianVault } from './persistence';
import { deriveObsidianGraph, normalizeObsidianBlockExternalIds } from './resolution';
import { renderObsidianViews } from './render';
import { ObsidianIngestionConfig, ObsidianManifestFile, ObsidianResolutionWarning } from './types';

export const OBSIDIAN_DERIVATION = {
  parserVersion: 'obsidian_parser_v4',
  rendererVersion: 'obsidian_renderer_v5',
  chunking: {
    ...ESTIMATED_TOKEN_COUNTER_STAMP,
    chunkingVersion: 'obsidian_chunking_v2',
    layers: createObsidianChunkLayers(),
    maxEmbedDepth: 4,
    maxExpandedNodes: 1_000,
    maxOutputChars: 100_000,
  },
} as const;

const OBSIDIAN_SOURCE = getSourceDefinition('obsidian');

export const obsidianIngestor: SourceIngestor<ObsidianIngestionConfig> = {
  sourceKey: OBSIDIAN_SOURCE.key,
  sourceName: OBSIDIAN_SOURCE.displayName,
  sourceCategoryKey: OBSIDIAN_SOURCE.categoryKey,
  sourceDescription: OBSIDIAN_SOURCE.description,
  ingesterKey: 'obsidian_vault_markdown',
  ingesterVersion: '0.1.0',
  run: runObsidianIngestion,
};

// Notion and Apple Notes exports are folders of Markdown notes, so they share
// the vault pipeline under their own source.
export const createNotesExportIngestor = (
  format: NotesExportFormat,
): SourceIngestor<ObsidianIngestionConfig> => {
  const source = getSourceDefinition(format);

  return {
    sourceKey: source.key,
    sourceName: source.displayName,
    sourceCategoryKey: source.categoryKey,
    sourceDescription: source.description,
    ingesterKey: `${format}_markdown_export`,
    ingesterVersion: '0.1.0',
    run: runObsidianIngestion,
  };
};

export async function runObsidianIngestion(
  context: IngestionRunContext,
  config: ObsidianIngestionConfig
): Promise<{ readonly metrics: Record<string, unknown> }> {
  validateObsidianIngestionConfig(config);
  const ingestionStartedAtMs = performance.now();
  const fullVaultImport = isFullObsidianVaultImport(config);
  assertPersistableObsidianImportScope({
    dryRun: context.options.dryRun,
    fullVaultImport,
  });

  writeProgress(`Discovering Obsidian vault at ${config.vaultPath}...`);
  const discoverStartedAtMs = performance.now();
  const manifest = await discoverObsidianVault({
    vaultPath: config.vaultPath,
    includeGlobs: config.includeGlobs,
    excludeGlobs: config.excludeGlobs,
    honorObsidianIgnoreFilters: config.honorObsidianIgnoreFilters,
    includeAttachments: config.includeAttachments,
    fileLimit: config.fileLimit,
  });
  const discoverMs = performance.now() - discoverStartedAtMs;

  writeProgress(`Reading ${manifest.markdownFiles.length} Obsidian Markdown files...`);
  const readMarkdownStartedAtMs = performance.now();
  const markdownFiles = await manifest.markdownFiles.reduce<
    Promise<readonly Awaited<ReturnType<typeof readMarkdownFileGuarded>>[]>
  >(async (promise, file) => {
    const accumulator = await promise;
    const readFile = await readMarkdownFileGuarded({
      file,
      failOnFileChangeDuringRead: config.failOnFileChangeDuringRead,
    });

    return [...accumulator, readFile];
  }, Promise.resolve([]));
  const readMarkdownMs = performance.now() - readMarkdownStartedAtMs;

  writeProgress('Parsing Obsidian Markdown and frontmatter...');
  const parseStartedAtMs = performance.now();
  const parsed = parseObsidianMarkdownFiles({
    files: markdownFiles,
    includeLlmWiki: config.includeLlmWiki,
    llmOwnedPathPrefixes: config.llmOwnedPathPrefixes,
    includeExomemGenerated: config.includeExomemGenerated,
    noteLimit: config.noteLimit,
    localTimezone: config.localTimezone,
  });
  const notes = normalizeObsidianBlockExternalIds(parsed.notes);
  const parseMs = performance.now() - parseStartedAtMs;

  writeProgress('Resolving Obsidian wikilinks, embeds, and block links...');
  const resolveStartedAtMs = performance.now();
  const derivedGraph = deriveObsidianGraph({
    notes,
    attachmentPaths: manifest.attachmentFiles.map((file) => file.relativePath),
  });
  const resolveMs = performance.now() - resolveStartedAtMs;
  const attachmentFilesToRead = selectAttachmentFilesToRead({
    includeAttachments: config.includeAttachments,
    includeUnreferencedAttachments: config.includeUnreferencedAttachments,
    manifestAttachmentFiles: manifest.attachmentFiles,
    referencedAttachmentPaths: derivedGraph.referencedAttachmentPaths,
  });

  writeProgress(`Reading ${attachmentFilesToRead.length} Obsidian attachment metadata rows...`);
  const readAttachmentStartedAtMs = performance.now();
  const attachmentFiles = await attachmentFilesToRead.reduce<
    Promise<readonly Awaited<ReturnType<typeof readAttachmentFileMetadata>>[]>
  >(async (promise, file) => {
    const accumulator = await promise;
    const readFile = await readAttachmentFileMetadata(file);

    return [...accumulator, readFile];
  }, Promise.resolve([]));
  const readAttachmentMs = performance.now() - readAttachmentStartedAtMs;

  const renderStartedAtMs = performance.now();
  const renderedViews = hasObsidianRenderedChunkLayers(config.chunking.layers)
    ? renderObsidianViews({
        notes,
        derivedGraph,
        constraints: {
          maxEmbedDepth: config.chunking.maxEmbedDepth,
          maxExpandedNodes: config.chunking.maxExpandedNodes,
          maxOutputChars: config.chunking.maxOutputChars,
        },
        includeBlockRenderedViews: shouldBuildObsidianBlockRenderedViews(config.chunking.layers),
        includePageRenderedSections: shouldBuildObsidianPageRenderedSections(
          config.chunking.layers
        ),
        includePageOutlineRendered: shouldBuildObsidianPageOutlineRendered(config.chunking.layers),
      })
    : {
        blockViews: [],
        pageSections: [],
        pageOutlines: [],
        warnings: [],
      };
  const renderMs = performance.now() - renderStartedAtMs;
  const allWarnings = [...derivedGraph.warnings, ...renderedViews.warnings];

  const vectorizationSetupStartedAtMs = performance.now();
  const vectorization = createVectorizationFromConfig(config.vectorization.backend);
  const tokenCounter = createEstimatedTokenCounter();
  const vectorizationSetupMs = performance.now() - vectorizationSetupStartedAtMs;

  writeProgress(
    `Persisting Obsidian vault (pages=${notes.length}, blocks=${notes.flatMap((note) => note.blocks).length}, relations=${derivedGraph.relations.length})...`
  );
  const persistStartedAtMs = performance.now();
  const persistenceMetrics = await persistObsidianVault(
    {
      prisma: context.prisma,
      sourceId: context.sourceId,
      importBatchId: context.importBatchId,
      ingestionRunId: context.ingestionRunId,
      vaultKey: config.vaultKey,
      vaultPath: manifest.vaultPath,
      vaultName: manifest.vaultName,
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
      fullVaultImport,
      writeProgress,
    },
    {
      markdownFiles,
      attachmentFiles,
      notes,
      derivedGraph,
      renderedViews,
    }
  );
  const persistMs = performance.now() - persistStartedAtMs;
  const totalMs = performance.now() - ingestionStartedAtMs;
  const profileTimingsMs = {
    discoverMs,
    readMarkdownMs,
    parseMs,
    resolveMs,
    readAttachmentMs,
    renderMs,
    vectorizationSetupMs,
    persistMs,
    totalMs,
  };

  if (config.profile) {
    writeProgress(
      `Profile: discover_ms=${discoverMs.toFixed(0)} read_markdown_ms=${readMarkdownMs.toFixed(0)} parse_ms=${parseMs.toFixed(0)} resolve_ms=${resolveMs.toFixed(0)} read_attachment_ms=${readAttachmentMs.toFixed(0)} render_ms=${renderMs.toFixed(0)} vectorization_setup_ms=${vectorizationSetupMs.toFixed(0)} persist_ms=${persistMs.toFixed(0)} total_ms=${totalMs.toFixed(0)}`
    );
  }

  return {
    metrics: {
      vaultPath: manifest.vaultPath,
      vaultKey: config.vaultKey,
      manifestHash: sha256Hex(
        JSON.stringify({
          markdown: manifest.markdownFiles.map((file) => ({
            path: file.relativePath,
            size: file.stat.sizeBytes,
            mtime: file.stat.mtimeMs,
          })),
          attachments: manifest.attachmentFiles.map((file) => ({
            path: file.relativePath,
            size: file.stat.sizeBytes,
            mtime: file.stat.mtimeMs,
          })),
        })
      ),
      discoveredMarkdownFileCount: manifest.markdownFiles.length,
      discoveredAttachmentFileCount: manifest.attachmentFiles.length,
      ignoredPathCount: manifest.ignoredPathCount,
      skippedLlmOwnedNoteCount: parsed.skippedLlmOwnedCount,
      skippedExomemGeneratedNoteCount: parsed.skippedExomemGeneratedCount,
      parsedNoteCount: notes.length,
      blockAnchorCount: notes.flatMap((note) => note.blocks).length,
      wikilinkCount: notes.flatMap((note) => note.links).length,
      markdownLinkCount: notes.flatMap((note) => note.markdownLinks).length,
      taskCount: notes.flatMap((note) => note.tasks).length,
      tagCount: notes.flatMap((note) => note.tags).length,
      ...persistenceMetrics,
      warningCount: allWarnings.length,
      warnings: summarizeWarnings(allWarnings),
      ...(config.profile
        ? {
            profileTimingsMs,
          }
        : {}),
      config: redactObsidianConfig(config),
    },
  };
}

const selectAttachmentFilesToRead = (input: {
  readonly includeAttachments: boolean;
  readonly includeUnreferencedAttachments: boolean;
  readonly manifestAttachmentFiles: readonly ObsidianManifestFile[];
  readonly referencedAttachmentPaths: readonly string[];
}): readonly ObsidianManifestFile[] => {
  if (!input.includeAttachments) {
    return [];
  }

  if (input.includeUnreferencedAttachments) {
    return input.manifestAttachmentFiles;
  }

  const referencedPathSet = new Set(input.referencedAttachmentPaths);

  return input.manifestAttachmentFiles.filter((file) => referencedPathSet.has(file.relativePath));
};

export const isFullObsidianVaultImport = (
  config: Pick<ObsidianIngestionConfig, 'includeGlobs' | 'excludeGlobs' | 'noteLimit' | 'fileLimit'>
): boolean =>
  config.noteLimit === undefined &&
  config.fileLimit === undefined &&
  config.excludeGlobs.length === 0 &&
  config.includeGlobs.some(isFullVaultIncludeGlob);

const isFullVaultIncludeGlob = (pattern: string): boolean => {
  const normalized = pattern.trim().replace(/^\.\//u, '').replace(/\\/gu, '/');

  return normalized === '**/*' || normalized === '**';
};

const validateObsidianIngestionConfig = (config: ObsidianIngestionConfig): void => {
  if (config.vaultPath.trim().length === 0) {
    throw new Error('vaultPath must not be empty.');
  }

  if (config.vaultKey.trim().length === 0) {
    throw new Error('vaultKey must not be empty.');
  }

  if (config.includeGlobs.length === 0) {
    throw new Error('includeGlobs must contain at least one pattern.');
  }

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

  if (config.chunking.maxEmbedDepth < 0) {
    throw new Error('chunking.maxEmbedDepth must be zero or greater.');
  }

  if (config.chunking.maxExpandedNodes <= 0) {
    throw new Error('chunking.maxExpandedNodes must be greater than zero.');
  }

  if (config.chunking.maxOutputChars <= 0) {
    throw new Error('chunking.maxOutputChars must be greater than zero.');
  }

  validateObsidianChunkLayers(config.chunking.layers);
  validateVectorizationBackendConfig(config.vectorization.backend);
};

const summarizeWarnings = (
  warnings: readonly ObsidianResolutionWarning[]
): readonly Record<string, unknown>[] => {
  const countsByCode = warnings.reduce<Record<string, number>>(
    (accumulator, warning) => ({
      ...accumulator,
      [warning.code]: (accumulator[warning.code] ?? 0) + 1,
    }),
    {}
  );

  return Object.entries(countsByCode)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([code, count]) => ({
      code,
      count,
    }));
};

const redactObsidianConfig = (config: ObsidianIngestionConfig): Record<string, unknown> => ({
  ...config,
  vectorization: {
    ...config.vectorization,
    backend: {
      ...config.vectorization.backend,
      apiKey: config.vectorization.backend.apiKey === undefined ? undefined : '[redacted]',
    },
  },
});

const writeProgress = (message: string): void => {
  process.stderr.write(`[obsidian] ${message}\n`);
};
