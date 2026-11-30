import type { PrismaClient } from '@prisma/client';
import { getSourceDefinition } from '../../sources/registry';
import {
  isUnavailableAccountLabel,
  resolveChatPeople,
  writeChatParticipants,
  type Identities,
} from '../chat-history/people';
import { retainNativeMessages } from '../chat-history/continuity';
import { nativeReferences, rememberReferences } from '../chat-history/references';
import { persistChatReactions } from '../chat-history/reactions';
import { buildChatTranscripts } from '../chat-history/transcripts';
import type { IngestionRunContext, SourceIngestor } from '../core/types';
import { persistSourceSync, type SyncRecordDraft } from '../engine';
import type { FacebookMessengerIngestionConfig } from '../facebook-messenger/ingester';
import { withSourceIngestLock } from '../shared/source-lock';
import { sha256Hex } from '../shared/hash';
import { stableJsonStringify } from '../shared/stable-json';
import { storedFileSizeBytes } from '../shared/file-size';
import { associateIdentityWithPrimaryUser } from '../shared/primary-user';
import { createVectorizationFromConfig } from '../vectorization';
import { adoptLegacyMessages } from './legacy';
import { buildTelegramMedia, messageModality, RAW_MEDIA } from './media';
import { buildTelegramReactionTargets } from './reactions';
import {
  fields,
  MESSAGE,
  NORMALIZATION_VERSION,
  readTelegramSnapshot,
  TRANSCRIPT,
  type TelegramEvent,
  type TelegramHistory,
} from './read';

import {
  RAW_MESSAGE,
  RAW_EXPORT,
  RAW_LOCATOR,
  messageEvidence,
  type MessageEvidence,
  locatorPath,
  replayEvidence,
} from './replay';

const source = getSourceDefinition('telegram');
const relationTypes = ['reply_to', 'pins'];
type Media = Awaited<ReturnType<typeof buildTelegramMedia>>;
const redacted = (e: TelegramEvent) => !e.body && !e.text && e.raw.type === 'message';

const meaningfulLabel = (value?: string) =>
  value && !isUnavailableAccountLabel(value) ? value : undefined;

async function preserveChatTitles(
  prisma: PrismaClient,
  sourceId: string,
  chats: TelegramHistory['chats'],
  historical: boolean
) {
  const missing = chats
    .filter((c) => historical || !meaningfulLabel(c.suppliedTitle))
    .map((c) => c.key);
  if (!missing.length) return chats;
  const stored = await prisma.collection.findMany({
    where: { sourceId, collectionTypeKey: 'telegram_chat', externalId: { in: missing } },
    select: { externalId: true, title: true, isStillParticipant: true, metadata: true },
  });
  const titles = new Map(stored.map((c) => [c.externalId, c]));
  return chats.map((c) => {
    const prior = titles.get(c.key);
    return {
      ...c,
      title: prior?.title ?? c.title,
      ...(historical && prior
        ? {
            left: prior.isStillParticipant === false,
            type: String(fields(prior.metadata).chat_type ?? c.type ?? 'unknown'),
          }
        : {}),
    };
  });
}

function draftMessage(
  e: TelegramEvent,
  people: Identities,
  media: Media,
  checksum: string,
  payloadPath: string,
  superseded: boolean
): SyncRecordDraft {
  const author = e.sender ? people.get(e.sender) : undefined;
  const attachments = media.summaries.get(e.id) ?? [];
  const location = fields(e.raw.location_information);
  const locations =
    e.at && typeof location.latitude === 'number' && typeof location.longitude === 'number'
      ? [{ latitude: location.latitude, longitude: location.longitude, capturedAt: e.at }]
      : [];
  const metadata = {
    normalization_version: NORMALIZATION_VERSION,
    sender_handle: e.sender ?? null,
    sender_display_name: meaningfulLabel(e.name) ?? author?.displayName ?? e.name ?? null,
    native_type: e.raw.type,
    action: e.raw.action ?? null,
    edited_at: e.editedAt?.toISOString() ?? null,
    forwarded_from: e.raw.forwarded_from ?? null,
    forwarded_from_id: e.raw.forwarded_from_id ?? null,
    saved_from: e.raw.saved_from ?? null,
    text_entities: e.raw.text_entities ?? (Array.isArray(e.raw.text) ? e.raw.text : null),
    poll: e.raw.poll ?? null,
    location_information: e.raw.location_information ?? null,
    reference: e.reference ?? null,
    attachments,
  };
  return {
    recordTypeKey: MESSAGE,
    externalId: e.id,
    collectionKey: e.chat,
    occurredAt: e.at,
    sourceOrderKey: (e.at?.toISOString() ?? '') + '/' + e.number.padStart(16, '0'),
    authorPersonId: author ? author.personId : undefined,
    authorIdentityId: author ? author.id : undefined,
    authorContinuity: e.sender ? undefined : 'prefer-stored',
    modality: locations.length ? 'LOCATION' : messageModality(e.body, attachments),
    metadata: {
      has_media: attachments.length > 0,
      is_edited: Boolean(e.editedAt),
      is_service: e.raw.type === 'service',
    },
    contentSignature: sha256Hex(stableJsonStringify([e.at, e.text, metadata])),
    version: {
      title: null,
      bodyText: e.text || null,
      startAt: e.at,
      endAt: e.at,
      metadata,
      locations,
    },
    rawItemLinks: [
      {
        rawTypeKey: RAW_MESSAGE,
        sourcePath: payloadPath,
        derivationTypeKey: superseded ? 'earlier_observation' : 'normalized_from_message',
      },
      {
        rawTypeKey: RAW_LOCATOR,
        sourcePath: locatorPath(checksum, e.id),
        derivationTypeKey: 'export_location',
      },
      {
        rawTypeKey: RAW_EXPORT,
        sourcePath: 'export/' + checksum + '/result.json',
        derivationTypeKey: 'export_snapshot',
      },
      ...(media.evidence.get(e.id) ?? []).map((sourcePath) => ({
        rawTypeKey: RAW_MEDIA,
        sourcePath,
        derivationTypeKey: 'attached_file',
      })),
    ],
  };
}
async function eligibleEvents(
  prisma: PrismaClient,
  sourceId: string,
  events: readonly TelegramEvent[]
) {
  const undated = events.filter((e) => !e.at).map((e) => e.id);
  const stored = await prisma.$queryRaw<
    { id: string; edited: string | null; dated: boolean }[]
  >`SELECT r.external_id AS id,v.metadata->>'edited_at' AS edited,r.occurred_at IS NOT NULL AS dated
      FROM active_records r JOIN record_versions v ON v.id=r.current_version_id
      WHERE r.source_id=${sourceId}::uuid AND r.record_type_key=${MESSAGE}
        AND (v.metadata->>'edited_at' IS NOT NULL OR r.external_id=ANY(${undated}::text[]))`;
  const previous = new Map(stored.map((row) => [row.id, row]));
  return events.filter((e) => {
    const row = previous.get(e.id);
    if (!e.at && row?.dated) return false;
    return !row?.edited || Date.parse(row.edited) <= (e.editedAt?.getTime() ?? 0);
  });
}
export const createTelegramIngestor = (
  createLockClient: () => PrismaClient
): SourceIngestor<FacebookMessengerIngestionConfig> => ({
  sourceKey: source.key,
  sourceName: source.displayName,
  sourceCategoryKey: source.categoryKey,
  sourceDescription: source.description,
  ingesterKey: 'telegram_desktop_json',
  ingesterVersion: '1.1.0',
  run: (context, config) =>
    withSourceIngestLock(createLockClient, context.sourceId, source.displayName, () =>
      ingestSnapshot(context, config)
    ),
});

async function resolveOwner(
  context: IngestionRunContext,
  native: TelegramHistory,
  historical: boolean,
  fallbackName?: string
) {
  const {
    prisma,
    sourceId,
    options: { dryRun },
  } = context;
  const previousOwner = await prisma.personIdentity.findFirst({
    where: { sourceId, person: { isPrimaryUser: true }, externalId: { startsWith: 'user' } },
    select: { externalId: true, displayName: true },
  });
  if (previousOwner?.externalId && native.owner && previousOwner.externalId !== native.owner)
    throw new Error(
      'This export belongs to another Telegram account. Select the export for this workspace.'
    );
  const owner = native.owner ?? previousOwner?.externalId ?? '';
  if (!dryRun && native.owner && !previousOwner) {
    const existing = await prisma.personIdentity.findUnique({
      where: { sourceId_externalId: { sourceId, externalId: native.owner } },
      select: { id: true, personId: true },
    });
    if (existing) await associateIdentityWithPrimaryUser(prisma, existing);
  }
  const ownerName =
    (historical ? previousOwner?.displayName : undefined) ??
    native.ownerName ??
    fallbackName ??
    previousOwner?.displayName ??
    native.labels.get(owner);
  return { owner, ownerName };
}

async function draftCollections(
  prisma: PrismaClient,
  sourceId: string,
  received: TelegramHistory['chats'],
  chats: readonly { key: string; title: string }[]
) {
  const receivedChats = new Map(received.map((c) => [c.key, c]));
  const chatKeys = chats.map((c) => c.key);
  const storedCollections = chatKeys.length
    ? await prisma.collection.findMany({
        where: { sourceId, collectionTypeKey: 'telegram_chat', externalId: { in: chatKeys } },
        select: { externalId: true, metadata: true },
      })
    : [];
  const storedMetadata = new Map(storedCollections.map((c) => [c.externalId, fields(c.metadata)]));
  return chats.map((c) => {
    const chat = receivedChats.get(c.key);
    return {
      collectionKey: c.key,
      externalId: c.key,
      collectionTypeKey: 'telegram_chat',
      title: c.title,
      isStillParticipant: chat ? !chat.left : undefined,
      metadata: { ...storedMetadata.get(c.key), ...(chat && { chat_type: chat.type ?? null }) },
    };
  });
}

function rawItemsForSnapshot(
  snapshot: Awaited<ReturnType<typeof readTelegramSnapshot>>,
  exportPath: string,
  media: Media,
  timezone: string,
  evidence: MessageEvidence
) {
  return [
    {
      rawTypeKey: RAW_EXPORT,
      sourcePath: exportPath,
      filePath: snapshot.path,
      sha256: snapshot.checksum,
      fileSizeBytes: storedFileSizeBytes(snapshot.size),
      mimeType: 'application/json',
      metadata: {},
    },
    ...snapshot.history.events.map((e) => ({
      rawTypeKey: RAW_MESSAGE,
      sourcePath: evidence(e.id).path,
      externalId: e.id,
      sourceTimestamp: e.at,
      sha256: evidence(e.id).hash,
      payloadJson: e.raw,
      metadata: {},
    })),
    ...snapshot.history.events.map((e) => ({
      rawTypeKey: RAW_LOCATOR,
      sourcePath: locatorPath(snapshot.checksum, e.id),
      externalId: e.id,
      sha256: evidence(e.id).hash,
      metadata: {
        timezone,
        payload_path: evidence(e.id).path,
        json_pointer: e.locator,
        export_sha256: snapshot.checksum,
        ...(snapshot.history.duplicateLocators.has(e.id)
          ? { json_pointers: snapshot.history.duplicateLocators.get(e.id) }
          : {}),
      },
    })),
    ...media.rawItems,
  ];
}

async function ingestSnapshot(
  context: IngestionRunContext,
  config: FacebookMessengerIngestionConfig
) {
  if (
    [config.threadLimit, config.threadPathPrefix, config.threadPathStartAt].some(
      (v) => v !== undefined
    )
  )
    throw new Error('Use a single-chat Telegram export to select a conversation.');
  const {
    prisma,
    sourceId,
    options: { dryRun },
  } = context;
  const timezone = config.chatLocalTimezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const snapshot = await readTelegramSnapshot(config.sourceDirectoryPath, timezone);
  const snapshotKey = snapshot.checksum;
  const exportPath = 'export/' + snapshotKey + '/result.json';
  const native = snapshot.history;
  const replay = await replayEvidence(prisma, sourceId, snapshotKey, native.events, timezone);
  const reactionTargets = await buildTelegramReactionTargets(
    snapshot.root,
    native.events,
    timezone,
    snapshotKey
  );
  const { owner, ownerName } = await resolveOwner(
    context,
    native,
    replay.historical,
    config.primaryUserName
  );
  const chatSource = {
    owner,
    transcript: TRANSCRIPT,
    eventTypes: [MESSAGE],
    normalizationVersion: NORMALIZATION_VERSION,
    compareSameTimeEvents: (a: string, b: string) =>
      Number(a.slice(a.lastIndexOf('/') + 1)) - Number(b.slice(b.lastIndexOf('/') + 1)),
  };
  const legacy = await adoptLegacyMessages(prisma, sourceId, native, dryRun);
  if (!dryRun)
    await prisma.chatReactionSnapshot.upsert({
      where: { sourceId_snapshotKey: { sourceId, snapshotKey } },
      create: { sourceId, snapshotKey },
      update: {},
    });
  const evidence = await messageEvidence(prisma, sourceId, native.events);
  const incoming = await eligibleEvents(
    prisma,
    sourceId,
    native.events.map((e) => replay.later.get(e.id)?.event ?? e)
  );
  const events = await retainNativeMessages(prisma, sourceId, MESSAGE, incoming, redacted);
  const chats = await preserveChatTitles(prisma, sourceId, native.chats, replay.historical);
  const people = await resolveChatPeople(
    chatSource,
    (handle) => Boolean(handle) && /^user\d+$/u.test(handle),
    prisma,
    sourceId,
    { ...native, events },
    ownerName,
    dryRun,
    replay.historical
  );
  const labels = new Map(
    [...native.labels.keys(), ...people.keys()].map((handle) => [
      handle,
      meaningfulLabel(native.labels.get(handle)) ??
        people.get(handle)?.displayName ??
        native.labels.get(handle) ??
        handle,
    ])
  );
  const history = { ...native, events, chats, labels };
  const media = await buildTelegramMedia(prisma, sourceId, snapshot.root, events, replay.later);
  const records = events.map((e) =>
    draftMessage(e, people, media, snapshotKey, evidence(e.id).path, replay.later.has(e.id))
  );
  const transcripts = await buildChatTranscripts(
    chatSource,
    prisma,
    sourceId,
    history,
    records,
    ownerName
  );
  const relations = await nativeReferences(
    prisma,
    sourceId,
    MESSAGE,
    relationTypes,
    events.flatMap((e) =>
      e.reference
        ? [
            {
              fromRecordTypeKey: MESSAGE,
              fromExternalId: e.id,
              toRecordTypeKey: MESSAGE,
              toExternalId: e.reference.target,
              relationTypeKey: e.reference.kind,
              metadata: {},
            },
          ]
        : []
    )
  );
  const { service } = createVectorizationFromConfig(config.vectorization.backend);
  const collections = await draftCollections(prisma, sourceId, history.chats, transcripts.chats);
  const result = await persistSourceSync(
    {
      ...context,
      batchSize: config.batchSize,
      dryRun,
      scope: {
        recordTypeKeys: [MESSAGE, TRANSCRIPT],
        chunkOwnerRecordTypeKeys: [TRANSCRIPT],
        managedChunkTypeKeys: ['message_window'],
        rawItemTypeKeys: [RAW_EXPORT, RAW_MESSAGE, RAW_LOCATOR, RAW_MEDIA],
        relationTypeKeys: relationTypes,
      },
      policies: {
        staleRecords: 'keep',
        accumulateRawItemLinks: true,
        singleAssetRoleKeys: [...new Set(media.versionAssetLinks.map((l) => l.roleKey))],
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
      collections,
      dryRunAdoption: legacy,
      records: [...records, ...transcripts.drafts],
      relations,
      mediaAssets: media.mediaAssets,
      versionAssetLinks: media.versionAssetLinks,
      rawItems: rawItemsForSnapshot(snapshot, exportPath, media, timezone, evidence),
      buildDesiredChunkRows: transcripts.chunks,
    }
  );
  if (!dryRun) {
    await rememberReferences(prisma, sourceId, MESSAGE, relations);
    await writeChatParticipants(chatSource, prisma, history, people, result, config.batchSize);
    await prisma.mediaAsset.updateMany({
      where: { sourceId, deletedAt: null, versionAssets: { none: {} } },
      data: { deletedAt: new Date() },
    });
    await transcripts.reconcileMembership();
    await persistChatReactions(prisma, {
      sourceId,
      recordType: MESSAGE,
      snapshot: snapshotKey,
      targets: reactionTargets,
      actorsByChat: new Map(),
      completeChats: new Set(),
    });
  }
  return {
    metrics: {
      messages: native.events.length,
      exportedRows: native.events.length + native.duplicateRows,
      duplicateRows: native.duplicateRows,
      chats: native.chats.length,
      attachments: media.versionAssetLinks.length,
      unavailableAttachments: media.unavailable,
      legacy: legacy.metrics,
      historicalSnapshot: replay.historical,
      embeddings: result.embeddingCount,
      syncPlan: result.syncPlan,
    },
  };
}
