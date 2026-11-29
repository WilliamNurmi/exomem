import { rememberReferences } from '../chat-history/references';
import { retainNativeMessages } from '../chat-history/continuity';
import { syncWhatsAppReactions } from './reactions';
import type { ContentModality } from '@prisma/client';

import { SourceIngestor } from '../core/types';
import { persistSourceSync, SourceSyncBundle, SyncRecordDraft } from '../engine';
import type { FacebookMessengerIngestionConfig } from '../facebook-messenger/ingester';
import { storedFileSizeBytes } from '../shared/file-size';
import { sha256Hex } from '../shared/hash';
import { createVectorizationFromConfig } from '../vectorization';
import { getSourceDefinition } from '../../sources/registry';
import { RAW_FILE, restoreKnownAttachments } from './attachments';
import { readMessageRelations, RELATIONS } from './relations';
import { Identities, resolvePeople, writeParticipants } from './people';
import { History, readWhatsAppHistory } from './read';
import { findSnapshot, loadSnapshot, Snapshot, SnapshotFile } from './snapshot';
import { Event } from './sqlite';
import { EVENT_TYPES, TRANSCRIPT, transcriptDrafts } from './transcripts';

const STAMP = 'whatsapp_ios_v1';
const source = getSourceDefinition('whatsapp');
const modality = (file?: SnapshotFile): ContentModality => {
  if (file?.mime?.startsWith('image/')) return 'IMAGE';
  if (file?.mime?.startsWith('video/')) return 'VIDEO';
  if (file?.mime?.startsWith('audio/')) return 'AUDIO';
  return file ? 'MIXED' : 'TEXT';
};
const databaseLinks = (name: string, files: ReadonlyMap<string, SnapshotFile>) =>
  ['', '-wal', '-journal']
    .filter((suffix) => files.has(name + suffix))
    .map((suffix) => ({
      rawTypeKey: RAW_FILE,
      sourcePath: name + suffix,
      derivationTypeKey: 'sqlite_row',
    }));
const eventDraft = (
  event: Event,
  identities: Identities,
  files: ReadonlyMap<string, SnapshotFile>
): SyncRecordDraft => {
  const author = event.sender ? identities.get(event.sender) : undefined;
  const attachments = event.attachments.map(({ path, role }) => ({ path, role }));
  const metadata = { ...event.metadata, sender_jid: event.sender, attachments };
  return {
    recordTypeKey: event.kind,
    externalId: event.id,
    collectionKey: event.chat,
    occurredAt: event.at,
    sourceOrderKey: [event.at?.toISOString() ?? '', event.id].join(':'),
    modality: modality(event.attachments.find((a) => a.role === 'attachment')?.file),
    authorPersonId: author?.personId,
    authorIdentityId: author?.id,
    metadata: {},
    contentSignature: sha256Hex(
      JSON.stringify([
        STAMP,
        event.chat,
        event.at,
        event.text,
        metadata,
        event.attachments.flatMap((a) => a.file?.sha256 ?? []),
      ])
    ),
    version: {
      title: null,
      bodyText: event.text,
      metadata: {
        ...metadata,
        source_database: event.database,
        source_row: event.rowKey,
        normalization_version: STAMP,
      },
    },
    rawItemLinks: databaseLinks(event.database, files),
  };
};

const attachmentBundle = (
  events: History['events']
): Pick<SourceSyncBundle, 'mediaAssets' | 'versionAssetLinks'> => {
  const files = new Map(
    events.flatMap((event) =>
      event.attachments.flatMap(({ file }) => (file ? [[file.storagePath, file] as const] : []))
    )
  );
  return {
    mediaAssets: [...files.values()].map((file) => ({
      storagePath: file.storagePath,
      modality: modality(file),
      mimeType: file.mime,
      sha256: file.sha256,
      fileSizeBytes: storedFileSizeBytes(file.size),
      metadata: {},
    })),
    versionAssetLinks: events.flatMap((event) =>
      event.attachments.flatMap(({ file, role, path }, sortOrder) =>
        file
          ? [
              {
                ownerRecordTypeKey: event.kind,
                ownerExternalId: event.id,
                storagePath: file.storagePath,
                roleKey: role,
                sortOrder,
                metadata: { source_path: path },
              },
            ]
          : []
      )
    ),
  };
};

const rawItems = (snapshot: Snapshot): SourceSyncBundle['rawItems'] =>
  [...snapshot.files.values()].map((file) => ({
    rawTypeKey: RAW_FILE,
    sourcePath: file.path,
    sha256: file.sha256,
    filePath: file.storagePath,
    mimeType: file.mime,
    fileSizeBytes: storedFileSizeBytes(file.size),
    metadata: { size_bytes: file.size },
  }));

export const whatsAppBackupIngestor: SourceIngestor<FacebookMessengerIngestionConfig> = {
  sourceKey: source.key,
  sourceName: source.displayName,
  sourceCategoryKey: source.categoryKey,
  sourceDescription: source.description,
  ingesterKey: 'whatsapp_ios_backup',
  ingesterVersion: '1.0.0',
  run: async (context, config) => {
    if (
      [
        config.threadLimit,
        config.threadPathPrefix,
        config.threadPathStartAt,
      ].some((v) => v !== undefined)
    )
      throw new Error(
        'WhatsApp backup ingestion indexes complete snapshots. Remove the Messenger thread selection flags.'
      );
    const path = findSnapshot(config.sourceDirectoryPath);
    if (!path)
      throw new Error('Stage the Finder backup with pnpm export:whatsapp before importing.');
    const snapshot = await loadSnapshot(path);
    const { prisma, sourceId } = context;
    const fromSnapshot = await readWhatsAppHistory(snapshot);
    const mediaHistory = await restoreKnownAttachments(
      prisma,
      sourceId,
      fromSnapshot,
      config.batchSize
    );
    const history = {
      ...mediaHistory,
      events: [
        ...(await retainNativeMessages(
          prisma,
          sourceId,
          'whatsapp_message',
          mediaHistory.events,
          (e) => e.kind === 'whatsapp_message' && e.metadata.message_type === 14
        )),
      ],
    };
    const legacy = await prisma.record.count({
      where: { sourceId, recordTypeKey: 'messenger_message' },
    });
    if (legacy)
      process.stderr.write(
        'Previously imported text chats use separate identifiers. Their overlap with this backup cannot be inferred from chat titles.\n'
      );
    const identities = await resolvePeople(
      prisma,
      sourceId,
      history,
      config.primaryUserName,
      context.options.dryRun
    );
    const records = history.events.map((event) => eventDraft(event, identities, snapshot.files));
    const transcripts = await transcriptDrafts(
      prisma,
      sourceId,
      history,
      records,
      config.primaryUserName
    );
    const relations = await readMessageRelations(prisma, sourceId, history);
    const { service } = createVectorizationFromConfig(config.vectorization.backend);
    const result = await persistSourceSync(
      {
        ...context,
        batchSize: config.batchSize,
        dryRun: context.options.dryRun,
        scope: {
          recordTypeKeys: [...EVENT_TYPES, TRANSCRIPT],
          chunkOwnerRecordTypeKeys: [TRANSCRIPT],
          rawItemTypeKeys: [RAW_FILE],
          managedChunkTypeKeys: ['message_window'],
          relationTypeKeys: RELATIONS,
        },
        policies: {
          staleRecords: 'keep',
          relationReconciliation: 'bundle-from-scope',
          unresolvedRelations: 'skip',
        },
        chunking: { tokenCounterKey: 'heuristic_v1', chunkRefreshMode: config.chunkRefreshMode },
        vectorization: {
          service,
          reusePrevious: true,
          embeddingModelKey: service.provider.modelKey,
          vectorizationVersion: config.vectorization.vectorizationVersion,
        },
        writeProgress: (line) => process.stdout.write(line + '\n'),
      },
      {
        records: [...records, ...transcripts.drafts],
        collections: transcripts.chats.map((chat) => ({
          collectionKey: chat.key,
          collectionTypeKey: 'whatsapp_chat',
          externalId: chat.key,
          title: chat.title,
          metadata: {},
        })),
        rawItems: rawItems(snapshot),
        relations,
        ...attachmentBundle(history.events),
        buildDesiredChunkRows: transcripts.chunks,
      }
    );
    if (!context.options.dryRun) {
      await transcripts.reconcileMembership();
      await writeParticipants(prisma, history, identities, result, config.batchSize);
      await rememberReferences(prisma, sourceId, 'whatsapp_message', relations);
      await syncWhatsAppReactions(prisma, sourceId, snapshot.checksum, fromSnapshot, identities);
    }
    return {
      metrics: {
        snapshotSha256: snapshot.checksum,
        chatCount: history.chats.length,
        recordCounts: Object.fromEntries(
          EVENT_TYPES.map((kind) => [kind, history.events.filter((e) => e.kind === kind).length])
        ),
        missingAttachmentReferences: history.events.reduce(
          (n, e) => n + e.attachments.filter((a) => !a.file).length,
          0
        ),
        mediaAssetCount: result.mediaAssetCount,
        embeddingCount: result.embeddingCount,
        syncPlan: result.syncPlan,
      },
    };
  },
};
