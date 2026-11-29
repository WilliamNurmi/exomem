import { nativeReferences, rememberReferences } from '../chat-history/references';
import { retainNativeMessages } from '../chat-history/continuity';
import { syncAppleReactions } from './reactions';
import { existsSync } from 'node:fs';
import { posix } from 'node:path';
import { getSourceDefinition } from '../../sources/registry';
import { resolveChatPeople, writeChatParticipants, type Identities } from '../chat-history/people';
import { buildChatTranscripts } from '../chat-history/transcripts';
import type { SourceIngestor } from '../core/types';
import { persistSourceSync, type SyncRecordDraft } from '../engine';
import type { FacebookMessengerIngestionConfig } from '../facebook-messenger/ingester';
import { sha256Hex } from '../shared/hash';
import { createVectorizationFromConfig } from '../vectorization';
import { attachmentPath, loadMedia, mimeType, modality, RAW_ATTACHMENT } from './media';
import { CHAT_SOURCE, MESSAGE, readAppleHistory, RELATIONS, type History } from './read';
import { hashFile, readSnapshot, type LocalFile, type Snapshot } from './snapshot';

const source = getSourceDefinition('apple_messages');
const RAW_MESSAGE = 'apple_messages_row';
const RAW_FILE = 'apple_messages_file';
const messagePath = (id: string) => 'message/' + id;
const dbFiles = async (snapshot: Snapshot) => {
  const files = [
    { name: 'chat.db', path: snapshot.path },
    ...['-wal', '-journal']
      .filter((suffix) => existsSync(snapshot.path + suffix))
      .map((suffix) => ({ name: 'chat.db' + suffix, path: snapshot.path + suffix })),
    ...(snapshot.manifest ? [{ name: 'manifest.json', path: snapshot.manifest }] : []),
  ];
  return Promise.all(
    files.map(async (f) => ({
      rawTypeKey: RAW_FILE,
      sourcePath: f.name,
      filePath: f.path,
      sha256: await hashFile(f.path),
      metadata: {},
    }))
  );
};
const messageDraft = (
  e: History['events'][number],
  files: ReadonlyMap<string, LocalFile | undefined>,
  identities: Identities,
  database: readonly { sourcePath: string; rawTypeKey: string }[]
): SyncRecordDraft => {
  const author = e.sender ? identities.get(e.sender) : undefined;
  const attachments = e.attachments.map((a) => {
    const file = files.get(a.guid);
    return {
      guid: a.guid,
      name: a.name,
      filename: a.filename === null ? null : posix.basename(a.filename),
      mime_type: mimeType(a),
      uti: a.uti,
      declared_bytes: a.declaredSize,
      actual_bytes: file?.size ?? null,
      sha256: file?.sha256 ?? null,
      is_sticker: a.sticker,
    };
  });
  const metadata = {
    sender_handle: e.sender ?? null,
    chat_guids: e.chats,
    subject: e.subject ?? null,
    service: e.raw.service ?? null,
    reaction: e.tapback ?? null,
    references: e.references,
    edited_at: e.editedAt ?? null,
    retracted_at: e.retractedAt ?? null,
    edit_history: e.revisions,
    edit_summary_base64: e.raw.message_summary_info ?? null,
    attachments,
    normalization_version: CHAT_SOURCE.normalizationVersion,
  };
  const rawLinks = [
    { rawTypeKey: RAW_MESSAGE, sourcePath: messagePath(e.id), derivationTypeKey: 'sqlite_row' },
    ...database.map((f) => ({
      rawTypeKey: f.rawTypeKey,
      sourcePath: f.sourcePath,
      derivationTypeKey: 'snapshot',
    })),
    ...attachments
      .filter((a) => a.sha256)
      .map((a) => ({
        rawTypeKey: RAW_ATTACHMENT,
        sourcePath: attachmentPath(a.guid),
        derivationTypeKey: 'attached_file',
      })),
  ];
  return {
    recordTypeKey: MESSAGE,
    externalId: e.id,
    collectionKey: e.chat,
    occurredAt: e.at,
    sourceOrderKey: [e.at?.toISOString() ?? '', e.id].join('/'),
    authorPersonId: author?.personId,
    authorIdentityId: author?.id,
    modality: e.attachments.length
      ? e.attachments.length === 1 && !e.body
        ? modality(mimeType(e.attachments[0]))
        : 'MIXED'
      : 'TEXT',
    metadata: {
      has_media: attachments.length > 0,
      is_reaction: Boolean(e.tapback),
      is_edited: Boolean(e.editedAt),
      is_retracted: Boolean(e.retractedAt),
    },
    contentSignature: sha256Hex(JSON.stringify([e.chat, e.at, e.text, metadata])),
    version: { title: null, bodyText: e.text, metadata },
    rawItemLinks: rawLinks,
  };
};

export const appleMessagesIngestor: SourceIngestor<FacebookMessengerIngestionConfig> = {
  sourceKey: source.key,
  sourceName: source.displayName,
  sourceCategoryKey: source.categoryKey,
  sourceDescription: source.description,
  ingesterKey: 'apple_messages_macos',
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
        'Native Messages ingestion requires a complete snapshot. Remove Messenger thread filters.'
      );
    const { prisma, sourceId } = context;
    const snapshot = await readSnapshot(config.sourceDirectoryPath);
    const database = await dbFiles(snapshot);
    const native = readAppleHistory(snapshot);
    const history = {
      ...native,
      events: [
        ...(await retainNativeMessages(
          prisma,
          sourceId,
          MESSAGE,
          native.events,
          (e) => !e.body && Boolean(e.retractedAt || e.unreadableBody)
        )),
      ],
    };
    const media = await loadMedia(prisma, sourceId, snapshot, history, config.batchSize);
    const people = await resolveChatPeople(
      CHAT_SOURCE,
      () => true,
      prisma,
      sourceId,
      history,
      config.primaryUserName,
      context.options.dryRun
    );
    const records = history.events.map((e) => messageDraft(e, media.files, people, database));
    const transcripts = await buildChatTranscripts(
      CHAT_SOURCE,
      prisma,
      sourceId,
      history,
      records,
      config.primaryUserName
    );
    const { service } = createVectorizationFromConfig(config.vectorization.backend);
    const relations = await nativeReferences(
      prisma,
      sourceId,
      MESSAGE,
      RELATIONS,
      history.events.flatMap((e) =>
        e.references.map((r) => ({
          fromRecordTypeKey: MESSAGE,
          fromExternalId: e.id,
          toRecordTypeKey: MESSAGE,
          toExternalId: r.target,
          relationTypeKey: r.key,
          metadata: { native_target: r.nativeTarget },
        }))
      )
    );
    const result = await persistSourceSync(
      {
        ...context,
        batchSize: config.batchSize,
        dryRun: context.options.dryRun,
        scope: {
          recordTypeKeys: [MESSAGE, CHAT_SOURCE.transcript],
          chunkOwnerRecordTypeKeys: [CHAT_SOURCE.transcript],
          managedChunkTypeKeys: ['message_window'],
          rawItemTypeKeys: [RAW_MESSAGE, RAW_FILE, RAW_ATTACHMENT],
          relationTypeKeys: RELATIONS,
        },
        policies: {
          staleRecords: 'keep',
          accumulateRawItemLinks: true,
          unresolvedRelations: 'skip',
          relationReconciliation: 'bundle-from-scope',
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
        collections: transcripts.chats.map((c) => ({
          collectionKey: c.key,
          externalId: c.key,
          collectionTypeKey: 'apple_messages_chat',
          title: c.title,
          metadata: {},
        })),
        records: [...records, ...transcripts.drafts],
        relations,
        ...media.bundle,
        rawItems: [
          ...database,
          ...media.bundle.rawItems,
          ...history.events.map((e) => ({
            rawTypeKey: RAW_MESSAGE,
            sourcePath: messagePath(e.id),
            externalId: e.id,
            sourceTimestamp: e.at,
            sha256: sha256Hex(JSON.stringify(e.raw)),
            payloadJson: e.raw,
            metadata: {},
          })),
        ],
        buildDesiredChunkRows: transcripts.chunks,
      }
    );
    if (!context.options.dryRun) {
      await transcripts.reconcileMembership();
      await rememberReferences(prisma, sourceId, MESSAGE, relations);
      await syncAppleReactions(
        prisma,
        sourceId,
        sha256Hex(JSON.stringify(database.map((f) => f.sha256))),
        new Set(
          native.events
            .filter((e) => e.tapback && e.references.some((r) => r.key === 'reaction_to'))
            .map((e) => e.id)
        )
      );
      await writeChatParticipants(CHAT_SOURCE, prisma, history, people, result, config.batchSize);
    }
    return {
      metrics: {
        messages: records.length,
        chats: history.chats.length,
        people: people.size,
        attachments: media.files.size,
        unavailableAttachments: [...media.files.values()].filter((f) => !f).length,
        unsupportedBodies: history.events.filter((e) => e.unreadableBody).length,
        embeddings: result.embeddingCount,
        syncPlan: result.syncPlan,
      },
    };
  },
};
