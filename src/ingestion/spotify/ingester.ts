import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

import { z } from 'zod';

import { getSourceDefinition } from '../../sources/registry';
import {
  createEstimatedTokenCounter,
  DOCUMENT_WINDOW_LAYER_KEY,
  withChunkSourceTextSpanMetadata,
} from '../chunking';
import { IngestionRunContext, SourceIngestor } from '../core/types';
import {
  persistSourceSync,
  SourceSyncBundle,
  SyncRecordDraft,
  syncRecordIdentityKey,
} from '../engine';
import { reuseIdenticalTexts } from '../listening-history/embeddings';
import { splitIntoBatches } from '../shared/batching';
import { sha256Hex } from '../shared/hash';
import { withSourceIngestLock } from '../shared/source-lock';
import { VectorizationService, VECTORIZATION_VERSION } from '../vectorization';
import { discoverHistory, HistoryMember, RAW_TYPE, rawDraft } from './discovery';
import { recordTypes } from './history';
import { PlaySlot, reconcileHistory, witnessKey } from './reconcile';

const NORMALIZATION = 'spotify_play_v1';
const tokenCounter = createEstimatedTokenCounter();
const memberMetadata = z.object({
  account: z.string(),
  label: z.string().nullable(),
  drop: z.string(),
  family: z.enum(['audio', 'video', 'music', 'podcast', 'basic']),
  name: z.string(),
});
const identityMetadata = z.object({ group: z.string() });
const rawLocators = z.object({
  locators: z.array(z.object({ path: z.string(), index: z.number().int() })),
});
const source = getSourceDefinition('spotify');

interface SpotifyConfig {
  readonly sourceDirectoryPath: string;
  readonly modelKey: string;
}

const playLocators = (slot: PlaySlot) => slot.witnesses.map(({ path, index }) => ({ path, index }));

function recordFor(slot: PlaySlot & { readonly externalId: string }): SyncRecordDraft {
  const { play, externalId } = slot;
  const end = new Date(play.end);
  const title = play.title ?? play.uri ?? 'Unidentified play';
  const bodyText = [title, play.creator, play.album].filter(Boolean).join(' — ');
  const locators = playLocators(slot);
  const metadata = {
    normalization_version: NORMALIZATION,
    precision: play.precision,
    medium: play.medium,
    uri: play.uri,
    creator: play.creator,
    album: play.album,
    ...play.attributes,
  };
  return {
    recordTypeKey: play.type,
    externalId,
    collectionKey: slot.account,
    modality: play.medium === 'video' ? 'VIDEO' : 'AUDIO',
    occurredAt: end,
    sourceOrderKey: play.end + '/' + externalId,
    metadata: { group: slot.group },
    contentSignature: sha256Hex(
      JSON.stringify([
        NORMALIZATION,
        play.end,
        play.duration,
        title,
        bodyText,
        Object.entries(metadata).sort(([a], [b]) => a.localeCompare(b)),
      ])
    ),
    version: {
      title,
      bodyText,
      endAt: end,
      durationMs: play.duration,
      metadata: { ...metadata, locators },
    },
    rawItemLinks: [...new Set(locators.map((l) => l.path))].map((sourcePath) => ({
      sourcePath,
      rawTypeKey: RAW_TYPE,
      derivationTypeKey: 'streaming_event',
    })),
  };
}

function makeBundle(
  plays: ReturnType<typeof reconcileHistory>['plays'],
  incoming: readonly HistoryMember[],
  members: readonly HistoryMember[]
): SourceSyncBundle {
  const records = plays.map(recordFor);
  const accounts = new Map(members.map((m) => [m.account, m.label]));
  return {
    collections: Array.from(accounts, ([account, label]) => ({
      collectionKey: account,
      collectionTypeKey: 'listening_history',
      externalId: account,
      title: label === null ? 'Listening history' : 'Listening history · ' + label,
      metadata: {},
    })),
    rawItems: incoming.map(rawDraft),
    records,
    relations: [],
    mediaAssets: [],
    versionAssetLinks: [],
    buildDesiredChunkRows: async ({ activeVersionByIdentityKey }) =>
      Promise.all(
        records
          .filter((r) => r.recordTypeKey !== 'spotify_unidentified_play')
          .map(async (r) => {
            const owner = activeVersionByIdentityKey[syncRecordIdentityKey(r)];
            if (!owner) throw new Error('Missing active Spotify play version.');
            const text = r.version.bodyText;
            if (text === null)
              throw new Error('Identified Spotify play is missing its catalog text.');
            return {
              id: randomUUID(),
              recordVersionId: owner.versionId,
              chunkTypeKey: DOCUMENT_WINDOW_LAYER_KEY,
              profileKey: 'atomic',
              chunkingVersion: 'spotify_atomic_v1',
              chunkIndex: 0,
              text,
              tokenCount: await tokenCounter.countTokens(text),
              metadata: {},
              sources: [
                {
                  sourceRecordVersionId: owner.versionId,
                  sourceUnitKey: 'play',
                  sourceUnitIndex: 0,
                  metadata: withChunkSourceTextSpanMetadata(undefined, {
                    chunkTextCharStart: 0,
                    chunkTextCharEnd: text.length,
                  }),
                },
              ],
            };
          })
      ),
  };
}

async function retainedMembers(context: IngestionRunContext, incoming: readonly HistoryMember[]) {
  const rows = await context.prisma.rawItem.findMany({
    where: {
      sourceId: context.sourceId,
      rawTypeKey: RAW_TYPE,
      sourcePath: { notIn: incoming.map((m) => m.sourcePath) },
    },
    select: { metadata: true, sourcePath: true, textPayload: true, sha256: true },
  });
  return rows.map((row) => {
    if (row.textPayload === null || row.sha256 === null)
      throw new Error(
        'Stored Spotify history member is incomplete. Restore the original export before retrying.'
      );
    return {
      ...memberMetadata.parse(row.metadata),
      sourcePath: row.sourcePath,
      hash: row.sha256,
      content: row.textPayload,
    };
  });
}

// Later drops may change the supporting rows without changing the searchable play.
async function reconcilePlayEvidence(
  context: IngestionRunContext,
  plays: ReturnType<typeof reconcileHistory>['plays'],
  previous: ReadonlyMap<string, ReadonlySet<string>>
) {
  const changed = plays.flatMap((slot) => {
    const prior = previous.get(slot.externalId);
    if (
      !prior ||
      (prior.size === slot.witnesses.length &&
        slot.witnesses.every((w) => prior.has(witnessKey(w))))
    )
      return [];
    return [
      {
        external_id: slot.externalId,
        type: slot.play.type,
        locators: playLocators(slot),
      },
    ];
  });
  await splitIntoBatches(changed, 250).reduce(async (pending, batch) => {
    await pending;
    await context.prisma.$executeRaw`
      WITH evidence AS (
        SELECT r.current_version_id AS version_id, p.locators
        FROM jsonb_to_recordset(${JSON.stringify(batch)}::jsonb) p(external_id text, type text, locators jsonb)
        JOIN records r ON r.external_id=p.external_id AND r.record_type_key=p.type AND r.source_id=${context.sourceId}::uuid
      ), desired AS (
        SELECT DISTINCT e.version_id, raw.id AS raw_id FROM evidence e
        CROSS JOIN LATERAL jsonb_array_elements(e.locators) locator
        JOIN raw_items raw ON raw.source_path=locator->>'path' AND raw.source_id=${context.sourceId}::uuid AND raw.raw_type_key=${RAW_TYPE}
      ), linked AS (
        INSERT INTO record_version_raw_items (id, record_version_id, raw_item_id, derivation_type_key, created_at)
        SELECT gen_random_uuid(), version_id, raw_id, 'streaming_event', now() FROM desired
        ON CONFLICT (record_version_id, raw_item_id) DO NOTHING
      ), unlinked AS (
        DELETE FROM record_version_raw_items l USING evidence e WHERE l.record_version_id=e.version_id
          AND l.derivation_type_key='streaming_event'
          AND NOT EXISTS (SELECT 1 FROM desired d WHERE d.version_id=e.version_id AND d.raw_id=l.raw_item_id)
      )
      UPDATE record_versions v SET metadata=jsonb_set(v.metadata, '{locators}', e.locators)
      FROM evidence e WHERE v.id=e.version_id AND v.metadata->'locators' IS DISTINCT FROM e.locators`;
  }, Promise.resolve());
}

async function sync(
  context: IngestionRunContext,
  incoming: readonly HistoryMember[],
  service: VectorizationService
) {
  const retained = await retainedMembers(context, incoming);
  const records = await context.prisma.record.findMany({
    where: { sourceId: context.sourceId, deletedAt: null, recordTypeKey: { in: [...recordTypes] } },
    select: {
      externalId: true,
      metadata: true,
      currentVersion: { select: { metadata: true } },
    },
  });
  const stored = records.flatMap((row) =>
    row.externalId === null
      ? []
      : [
          {
            externalId: row.externalId,
            group: identityMetadata.parse(row.metadata).group,
            witnesses:
              row.currentVersion === null
                ? []
                : rawLocators.parse(row.currentVersion.metadata).locators.map(witnessKey),
          },
        ]
  );
  const { plays, metrics } = reconcileHistory([...incoming, ...retained], stored);
  const bundle = makeBundle(plays, incoming, [...incoming, ...retained]);
  const result = await persistSourceSync(
    {
      prisma: context.prisma,
      sourceId: context.sourceId,
      importBatchId: context.importBatchId,
      ingestionRunId: context.ingestionRunId,
      batchSize: 250,
      scope: {
        recordTypeKeys: recordTypes,
        chunkOwnerRecordTypeKeys: recordTypes,
        managedChunkTypeKeys: [DOCUMENT_WINDOW_LAYER_KEY],
        relationTypeKeys: [],
        rawItemTypeKeys: [RAW_TYPE],
      },
      // The bundle replays all retained exports. Only newly reconciled provisional duplicates can disappear.
      policies: {
        staleRecords: 'soft-delete',
        relationReconciliation: 'bundle-from-scope',
        unresolvedRelations: 'skip',
      },
      chunking: { tokenCounterKey: tokenCounter.key, chunkRefreshMode: 'changed' },
      vectorization: {
        vectorizationVersion: VECTORIZATION_VERSION,
        embeddingModelKey: service.provider.modelKey,
        service: reuseIdenticalTexts(service),
      },
      dryRun: context.options.dryRun,
      writeProgress: (message) => process.stderr.write(message + '\n'),
    },
    bundle
  );
  if (!context.options.dryRun) {
    await reconcilePlayEvidence(
      context,
      plays,
      new Map(stored.map((s) => [s.externalId, new Set(s.witnesses)]))
    );
  }
  return {
    metrics: {
      ...metrics,
      plays: plays.length,
      incomingMembers: incoming.length,
      retainedMembers: retained.length,
      syncPlan: result.syncPlan,
      chunks: result.chunkCount,
      embeddings: result.embeddingCount,
    },
  };
}

export function spotifyIngestor(
  service: VectorizationService,
  createLockClient: () => PrismaClient
): SourceIngestor<SpotifyConfig> {
  return {
    sourceKey: source.key,
    sourceName: source.displayName,
    sourceCategoryKey: source.categoryKey,
    sourceDescription: source.description,
    ingesterKey: 'spotify_streaming_history',
    ingesterVersion: '1.0.0',
    run: async (context, config) => {
      const incoming = await discoverHistory(config.sourceDirectoryPath);
      return withSourceIngestLock(createLockClient, context.sourceId, 'Spotify', () =>
        sync(context, incoming, service)
      );
    },
  };
}
