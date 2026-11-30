import { PrismaClient } from '@prisma/client';

import { getSourceDefinition } from '../../sources/registry';
import { createEstimatedTokenCounter } from '../chunking';
import { SourceIngestor } from '../core/types';
import { MESSENGER_DERIVATION } from '../facebook-messenger/ingester';
import { persistMessengerThreads } from '../facebook-messenger/persistence';
import { withSourceIngestLock } from '../shared/source-lock';
import { VECTORIZATION_VERSION } from '../vectorization';
import { VectorizationService } from '../vectorization/types';

import { loadInstagramExport } from './archive';
import { buildInstagramThreads } from './transform';

import { syncMetaReactions } from '../meta/reactions';
import { sha256Hex } from '../shared/hash';

interface InstagramConfig {
  readonly sourceDirectoryPath: string;
  readonly modelKey: string;
}

export function instagramIngestor(
  service: VectorizationService,
  createClient: () => PrismaClient
): SourceIngestor<InstagramConfig> {
  const source = getSourceDefinition('instagram');
  return {
    sourceKey: source.key,
    sourceName: source.displayName,
    sourceCategoryKey: source.categoryKey,
    sourceDescription: source.description,
    ingesterKey: 'instagram_direct_messages',
    ingesterVersion: '1.0.0',
    run: async (context, config) => {
      const { pages, profileName } = await loadInstagramExport(config.sourceDirectoryPath);
      const threads = buildInstagramThreads(pages);
      return withSourceIngestLock(createClient, context.sourceId, 'Instagram', async () => {
        const metrics = await persistMessengerThreads(
          {
            prisma: context.prisma,
            sourceId: context.sourceId,
            ingestionRunId: context.ingestionRunId,
            importBatchId: context.importBatchId,
            primaryUserName: profileName,
            dryRun: context.options.dryRun,
            batchSize: 250,
            writeProgress: (line) => process.stderr.write(`[instagram] ${line}\n`),
            chunkingVersion: MESSENGER_DERIVATION.chunking.chunkingVersion,
            chunkLayers: MESSENGER_DERIVATION.chunking.layers,
            chunkRefreshMode: 'changed',
            messageIdentityVersion: MESSENGER_DERIVATION.messageIdentityVersion,
            tokenCounter: createEstimatedTokenCounter(),
            vectorizationVersion: VECTORIZATION_VERSION,
            vectorizationService: service,
          },
          threads,
          pages.map((page) => page.rawItem)
        );
        const snapshot = sha256Hex(JSON.stringify(pages.map((p) => p.rawItem.sha256).sort()));
        const reactionTargets = context.options.dryRun
          ? 0
          : await syncMetaReactions(
              context.prisma,
              context.sourceId,
              snapshot,
              threads,
              'source'
            );
        return { metrics: { ...metrics, pageCount: pages.length, reactionTargets } };
      });
    },
  };
}
