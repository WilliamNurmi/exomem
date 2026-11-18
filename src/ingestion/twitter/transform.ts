import { createHash } from 'node:crypto';
import { basename } from 'node:path';

import { ESTIMATED_TOKEN_COUNTER_STAMP } from '../chunking/token-counters';
import { VECTORIZATION_VERSION } from '../vectorization/config';
import { normalizeText } from '../shared/text-normalization';

import {
  ParsedTwitterAccount,
  ParsedTwitterDmConversationEntry,
  ParsedTwitterDmConversationChunk,
  ParsedTwitterLike,
  ParsedTwitterMessageEvent,
  ParsedTwitterNoteTweet,
  ParsedTwitterTweet,
  TwitterCollectionDraft,
  TwitterIdentityDraft,
  TwitterImportBundle,
  TwitterLoadedArchive,
  TwitterRawItemDraft,
  TwitterRecordDraft,
  TwitterTranscriptUnitDraft,
} from './types';
import {
  compareNumericStringLike,
  normalizeMessageEventConversationId,
  parseDmConversationChunks,
  parseLikes,
  parseMessageEvents,
  parseNoteTweets,
  parseSingletonAccount,
  parseSingletonProfile,
  parseTweets,
  readArray,
  readOptionalObject,
  readOptionalString,
  readRequiredString,
} from './validation';

interface IdentityResolverState {
  readonly byStableKey: ReadonlyMap<string, IdentityAccumulator>;
  readonly stableKeyByAccountId: ReadonlyMap<string, string>;
  readonly stableKeyByUsername: ReadonlyMap<string, string>;
  readonly ambiguousUsernames: ReadonlySet<string>;
}

interface IdentityAccumulator {
  readonly stableKey: string;
  readonly accountId?: string;
  readonly username?: string;
  readonly displayName?: string;
  readonly profileUrl?: string;
  readonly isPrimaryUser: boolean;
  readonly metadata: Record<string, unknown>;
}

interface DmConversationAccumulator {
  readonly conversationId: string;
  readonly conversationKind: 'direct' | 'group';
  readonly participantAccountIds: readonly string[];
  readonly latestConversationName?: string;
  readonly isPending: boolean | null;
  readonly isStillParticipant: boolean | null;
  readonly messageRecords: readonly TwitterRecordDraft[];
  readonly eventRecords: readonly TwitterRecordDraft[];
  readonly transcriptUnits: readonly TwitterTranscriptUnitDraft[];
}

interface DmMessagePlan {
  readonly event: ParsedTwitterDmConversationEntry & {
    readonly eventType: 'messageCreate';
  };
  readonly participantAccountIds: readonly string[];
}

type DmStructuralEntry = ParsedTwitterDmConversationEntry & {
  readonly eventType:
    | 'participantsJoin'
    | 'participantsLeave'
    | 'conversationNameUpdate'
    | 'joinConversation';
};

const PRIMARY_USER_STABLE_KEY = 'account:primary_user';
export const TWITTER_DOCUMENT_CHUNKING_VERSION = 'twitter_document_chunking_v1';
export const TWITTER_DM_CHUNKING_VERSION = 'twitter_dm_chunking_v1';
const TWITTER_NORMALIZATION_VERSION = 'twitter_text_v1';
const DEFAULT_TWEET_MEDIA_DIRECTORY = 'data/tweets_media';
const DEFAULT_DIRECT_MESSAGE_MEDIA_DIRECTORY = 'data/direct_messages_media';
const DEFAULT_GROUP_DIRECT_MESSAGE_MEDIA_DIRECTORY = 'data/direct_messages_group_media';

export const transformTwitterArchive = (
  archive: TwitterLoadedArchive,
): TwitterImportBundle => {
  const account = parseSingletonAccount(archive.datasets.account);
  const profile = parseSingletonProfile(archive.datasets.profile);
  const tweets = parseTweets(archive.datasets.tweets);
  const noteTweets = parseNoteTweets(archive.datasets.noteTweet);
  const likes = parseLikes(archive.datasets.like);
  const directMessages = parseDmConversationChunks(
    archive.datasets.directMessages,
    'directMessages',
  );
  const directMessagesGroup = parseDmConversationChunks(
    archive.datasets.directMessagesGroup,
    'directMessagesGroup',
  );
  const messageEvents = parseMessageEvents(archive.datasets.messageEvent);
  const warnings = [
    ...collectUnsupportedMessageEventWarnings(messageEvents),
  ];
  const mediaDirectories = resolveTwitterArchiveMediaDirectories(archive);
  const initialResolverState = createIdentityResolverState();
  const withPrimaryUser = registerIdentityEvidence(initialResolverState, {
    accountId: account.accountId,
    username: account.username,
    displayName: account.accountDisplayName,
    profileUrl: buildUsernameProfileUrl(account.username),
    isPrimaryUser: true,
    metadata: {
      evidence_types: ['account', 'profile'],
      account_email: account.email,
      account_created_via: account.createdVia,
      account_created_at: account.createdAtRaw,
      bio: profile.bio,
      website: profile.website,
      location: profile.location,
      avatar_media_url: profile.avatarMediaUrl,
    },
  });
  const withIdentityEvidence = collectIdentityEvidence({
    state: withPrimaryUser,
    accountId: account.accountId,
    accountUsername: account.username,
    tweets,
    noteTweets,
    directMessages,
    directMessagesGroup,
    messageEvents,
    archive,
  });
  const directConversationRecords = buildDmConversationRecords({
    conversations: directMessages,
    conversationKind: 'direct',
    primaryAccountId: account.accountId,
    identityState: withIdentityEvidence,
    archiveEntries: archive.entries,
    mediaDirectory: mediaDirectories.directMessages,
  });
  const groupConversationRecords = buildDmConversationRecords({
    conversations: directMessagesGroup,
    conversationKind: 'group',
    primaryAccountId: account.accountId,
    identityState: withIdentityEvidence,
    archiveEntries: archive.entries,
    mediaDirectory: mediaDirectories.directMessagesGroup,
  });
  const conversationById = [...directConversationRecords, ...groupConversationRecords].reduce<
    ReadonlyMap<string, DmConversationAccumulator>
  >(
    (accumulator, conversation) =>
      new Map(accumulator).set(conversation.conversationId, conversation),
    new Map<string, DmConversationAccumulator>(),
  );
  const directConversationIdByParticipantSet = directConversationRecords.reduce<Map<string, string>>(
    (accumulator, conversation) =>
      accumulator.set(
        buildDirectConversationParticipantSetKey(conversation.participantAccountIds),
        conversation.conversationId,
      ),
    new Map<string, string>(),
  );
  const messageEventRecords = buildMessageEventRecords({
    messageEvents,
    identityState: withIdentityEvidence,
    conversationById,
    directConversationIdByParticipantSet,
  });
  const accountActivityRecords = [
    ...buildTweetRecords({
      tweets,
      primaryAccountId: account.accountId,
      identityState: withIdentityEvidence,
      archiveEntries: archive.entries,
      mediaDirectory: mediaDirectories.tweets,
    }),
    ...buildNoteTweetRecords({
      noteTweets,
      primaryAccountId: account.accountId,
      identityState: withIdentityEvidence,
    }),
    ...buildLikeRecords({
      likes,
      primaryAccountId: account.accountId,
      primaryUserTitle: account.accountDisplayName,
    }),
  ];
  const dmCollections = buildCollectionDrafts({
    conversations: [...conversationById.values()],
    identityState: withIdentityEvidence,
    primaryAccountId: account.accountId,
  });
  const dmRecords = [
    ...Array.from(conversationById.values()).flatMap((conversation) => [
      ...conversation.messageRecords,
      ...conversation.eventRecords,
      buildTranscriptRecord({
        conversation,
        identityState: withIdentityEvidence,
      }),
    ]),
    ...messageEventRecords,
  ];
  const rawItems = [
    ...buildEvidenceRawItems({
      archive,
      account,
    }),
    ...buildIdentitySidecarRawItems(archive),
  ];
  const records = [...accountActivityRecords, ...dmRecords];
  const identityDrafts = Array.from(withIdentityEvidence.byStableKey.values())
    .map(toIdentityDraft)
    .sort((left, right) => left.externalId.localeCompare(right.externalId));
  const mediaReferenceCount = records.reduce(
    (count, record) => count + record.mediaReferences.length,
    0,
  );

  return {
    archivePath: archive.archivePath,
    manifest: archive.manifest,
    identities: identityDrafts,
    collections: dmCollections,
    records,
    rawItems,
    warnings,
    metrics: {
      tweetCount: accountActivityRecords.filter((record) => record.recordTypeKey === 'twitter_tweet').length,
      noteTweetCount: accountActivityRecords.filter(
        (record) => record.recordTypeKey === 'twitter_note_tweet',
      ).length,
      likeCount: accountActivityRecords.filter((record) => record.recordTypeKey === 'twitter_like').length,
      dmConversationCount: dmCollections.length,
      dmMessageCount: dmRecords.filter((record) => record.recordTypeKey === 'twitter_dm_message').length,
      dmEventCount: dmRecords.filter((record) => record.recordTypeKey === 'twitter_dm_event').length,
      dmTranscriptCount: dmRecords.filter(
        (record) => record.recordTypeKey === 'twitter_dm_transcript',
      ).length,
      identityCount: identityDrafts.length,
      mediaReferenceCount,
      warningCount: warnings.length,
      rawItemCount: rawItems.length + records.filter((record) => record.rawItem !== undefined).length,
    },
  };
};

const buildTweetRecords = (input: {
  readonly tweets: readonly ParsedTwitterTweet[];
  readonly primaryAccountId: string;
  readonly identityState: IdentityResolverState;
  readonly archiveEntries: readonly string[];
  readonly mediaDirectory: string;
}): readonly TwitterRecordDraft[] =>
  input.tweets.map((tweet) => {
    const normalizedText = normalizeTwitterBody({
      rawText: tweet.fullText,
      urlReplacements: [
        ...tweet.urls.map((url) => ({
          token: url.url,
          replacement: url.expandedUrl ?? url.displayUrl ?? url.url,
        })),
        ...tweet.media.map((media) => ({
          token: media.urlToken,
          replacement: '[media]',
        })),
      ],
    });
    const mediaReferences = resolveTweetMediaReferences(
      tweet,
      input.archiveEntries,
      input.mediaDirectory,
    );
    const payloadMediaCount = tweet.media.length;
    const resolvedMediaCount = mediaReferences.length;
    const replyTargetStableIdentityKey =
      tweet.inReplyToUserId === undefined && tweet.inReplyToScreenName === undefined
        ? undefined
        : resolveOptionalStableIdentityKey(input.identityState, {
            accountId: tweet.inReplyToUserId,
            username: tweet.inReplyToScreenName,
          });
    const participantKeys = [
      {
        stableIdentityKey: resolveStableIdentityKey(input.identityState, {
          accountId: input.primaryAccountId,
        }),
        roleKey: 'author',
      },
      ...tweet.mentions.flatMap((mention) => {
        const stableIdentityKey = resolveOptionalStableIdentityKey(
          input.identityState,
          mention,
        );

        return stableIdentityKey === undefined
          ? []
          : [
              {
                stableIdentityKey,
                roleKey: 'mentioned',
                metadata: {
                  source: 'tweet_entities.user_mentions',
                },
              },
            ];
      }),
      ...(replyTargetStableIdentityKey === undefined
        ? []
        : [
            {
              stableIdentityKey: replyTargetStableIdentityKey,
              roleKey: 'reply_target',
              metadata: {
                source: 'tweet_reply_target',
              },
            },
          ]),
    ];
    const title = buildRecordTitle(normalizedText.normalizedText, 'Tweet');
    const contentSignature = buildContentSignature({
      recordTypeKey: 'twitter_tweet',
      normalizedBodyText: normalizedText.normalizedText,
      mediaReferences,
      languageCode: tweet.lang,
      normalizationVersion: TWITTER_NORMALIZATION_VERSION,
      chunkingVersion: TWITTER_DOCUMENT_CHUNKING_VERSION,
      tokenCounterKey: ESTIMATED_TOKEN_COUNTER_STAMP.tokenCounterKey,
      vectorizationVersion: VECTORIZATION_VERSION,
    });

    return {
      recordTypeKey: 'twitter_tweet',
      modality: payloadMediaCount === 0 && resolvedMediaCount === 0 ? 'TEXT' : 'MIXED',
      externalId: tweet.id,
      authorStableIdentityKey: resolveStableIdentityKey(input.identityState, {
        accountId: input.primaryAccountId,
      }),
      occurredAt: tweet.createdAt,
      sourceOrderKey: buildTemporalSourceOrderKey(tweet.createdAt, tweet.id),
      recordMetadata: {
        reply_status_id: tweet.inReplyToStatusId,
        reply_user_id: tweet.inReplyToUserId,
        reply_screen_name: tweet.inReplyToScreenName,
        source_client: stripHtmlAnchorText(tweet.source),
        has_media: payloadMediaCount > 0,
        media_count: payloadMediaCount,
        resolved_media_count: resolvedMediaCount,
      },
      version: {
        title,
        bodyText: normalizedText.normalizedText,
        languageCode: tweet.lang,
        startAt: tweet.createdAt,
        endAt: tweet.createdAt,
        metadata: {
          normalization_version: TWITTER_NORMALIZATION_VERSION,
          normalization_steps: normalizedText.normalizationSteps,
          raw_text_sha256: sha256Hex(tweet.fullText),
          normalized_text_sha256: sha256Hex(normalizedText.normalizedText),
          created_at_raw: tweet.createdAtRaw,
          edit_info: tweet.editInfo,
          payload_source: tweet.source,
          media_count: payloadMediaCount,
          resolved_media_count: resolvedMediaCount,
          content_signature_v1: contentSignature,
        },
        contentSignature,
      },
      rawItem: {
        rawTypeKey: 'twitter_tweet',
        sourcePath: tweet.sourcePath,
        externalId: tweet.id,
        sourceTimestamp: tweet.createdAt,
        payloadJson: tweet.payload,
        textPayload: tweet.fullText,
        metadata: {
          archive_entry_path: tweet.archiveEntryPath,
          created_at_raw: tweet.createdAtRaw,
        },
      },
      participants: dedupeParticipants(participantKeys),
      relations:
        tweet.inReplyToStatusId === undefined
          ? []
          : [
              {
                relationTypeKey: 'reply_to',
                toRecordTypeKey: 'twitter_tweet',
                toExternalId: tweet.inReplyToStatusId,
                metadata: {
                  reply_target_user_id: tweet.inReplyToUserId,
                },
              },
            ],
      mediaReferences,
    };
  });

const buildNoteTweetRecords = (input: {
  readonly noteTweets: readonly ParsedTwitterNoteTweet[];
  readonly primaryAccountId: string;
  readonly identityState: IdentityResolverState;
}): readonly TwitterRecordDraft[] =>
  input.noteTweets.map((noteTweet) => {
    const normalizedText = normalizeTwitterBody({
      rawText: noteTweet.text,
      urlReplacements: noteTweet.urls.flatMap((url) => {
        const replacement = url.expandedUrl ?? url.displayUrl ?? url.url;

        return replacement === undefined
          ? []
          : [
              {
                token: url.url,
                replacement,
              },
            ];
      }),
    });
    const participants = [
      {
        stableIdentityKey: resolveStableIdentityKey(input.identityState, {
          accountId: input.primaryAccountId,
        }),
        roleKey: 'author',
      },
      ...noteTweet.mentions.flatMap((mention) => {
        const stableIdentityKey = resolveOptionalStableIdentityKey(input.identityState, {
          username: mention.username,
        });

        return stableIdentityKey === undefined
          ? []
          : [
              {
                stableIdentityKey,
                roleKey: 'mentioned',
                metadata: {
                  source: 'note_tweet_mentions',
                },
              },
            ];
      }),
    ];
    const title = buildRecordTitle(normalizedText.normalizedText, 'Note tweet');
    const contentSignature = buildContentSignature({
      recordTypeKey: 'twitter_note_tweet',
      normalizedBodyText: normalizedText.normalizedText,
      mediaReferences: [],
      normalizationVersion: TWITTER_NORMALIZATION_VERSION,
      chunkingVersion: TWITTER_DOCUMENT_CHUNKING_VERSION,
      tokenCounterKey: ESTIMATED_TOKEN_COUNTER_STAMP.tokenCounterKey,
      vectorizationVersion: VECTORIZATION_VERSION,
    });

    return {
      recordTypeKey: 'twitter_note_tweet',
      modality: 'TEXT',
      externalId: noteTweet.id,
      authorStableIdentityKey: resolveStableIdentityKey(input.identityState, {
        accountId: input.primaryAccountId,
      }),
      occurredAt: noteTweet.createdAt,
      sourceOrderKey: buildTemporalSourceOrderKey(noteTweet.createdAt, noteTweet.id),
      recordMetadata: {
        updated_at_raw: noteTweet.updatedAtRaw,
      },
      version: {
        title,
        bodyText: normalizedText.normalizedText,
        startAt: noteTweet.createdAt,
        endAt: noteTweet.updatedAt ?? noteTweet.createdAt,
        metadata: {
          normalization_version: TWITTER_NORMALIZATION_VERSION,
          normalization_steps: normalizedText.normalizationSteps,
          raw_text_sha256: sha256Hex(noteTweet.text),
          normalized_text_sha256: sha256Hex(normalizedText.normalizedText),
          created_at_raw: noteTweet.createdAtRaw,
          updated_at_raw: noteTweet.updatedAtRaw,
          lifecycle: noteTweet.lifecycle,
          content_signature_v1: contentSignature,
        },
        contentSignature,
      },
      rawItem: {
        rawTypeKey: 'twitter_note_tweet',
        sourcePath: noteTweet.sourcePath,
        externalId: noteTweet.id,
        sourceTimestamp: noteTweet.createdAt,
        payloadJson: noteTweet.payload,
        textPayload: noteTweet.text,
        metadata: {
          archive_entry_path: noteTweet.archiveEntryPath,
        },
      },
      participants: dedupeParticipants(participants),
      relations: [],
      mediaReferences: [],
    };
  });

const buildLikeRecords = (input: {
  readonly likes: readonly ParsedTwitterLike[];
  readonly primaryAccountId: string;
  readonly primaryUserTitle: string;
}): readonly TwitterRecordDraft[] => {
  const primaryStableKey = PRIMARY_USER_STABLE_KEY;

  return input.likes.map((like) => {
    const normalizedText = normalizeTwitterBody({
      rawText: like.fullText ?? '',
      urlReplacements: [],
    });
    const title = buildRecordTitle(normalizedText.normalizedText, 'Like');
    const contentSignature = buildContentSignature({
      recordTypeKey: 'twitter_like',
      normalizedBodyText: normalizedText.normalizedText,
      mediaReferences: [],
      normalizationVersion: TWITTER_NORMALIZATION_VERSION,
      chunkingVersion: TWITTER_DOCUMENT_CHUNKING_VERSION,
      tokenCounterKey: ESTIMATED_TOKEN_COUNTER_STAMP.tokenCounterKey,
      vectorizationVersion: VECTORIZATION_VERSION,
    });

    return {
      recordTypeKey: 'twitter_like',
      modality: 'TEXT',
      externalId: like.tweetId,
      authorStableIdentityKey: primaryStableKey,
      occurredAt: null,
      sourceOrderKey: buildArchiveOrderKey(like.partIndex, like.rowIndex),
      recordMetadata: {
        temporal_fidelity: 'unknown',
        expanded_url: like.expandedUrl,
        archive_like_text_available: like.fullText !== null,
      },
      version: {
        title,
        bodyText:
          normalizedText.normalizedText.length > 0
            ? normalizedText.normalizedText
            : null,
        startAt: null,
        endAt: null,
        metadata: {
          normalization_version: TWITTER_NORMALIZATION_VERSION,
          normalization_steps: normalizedText.normalizationSteps,
          raw_text_sha256: sha256Hex(like.fullText ?? ''),
          normalized_text_sha256: sha256Hex(normalizedText.normalizedText),
          temporal_fidelity: 'unknown',
          archive_like_text_available: like.fullText !== null,
          content_signature_v1: contentSignature,
        },
        contentSignature,
      },
      rawItem: {
        rawTypeKey: 'twitter_like',
        sourcePath: like.sourcePath,
        externalId: like.tweetId,
        payloadJson: like.payload,
        textPayload: like.fullText,
        metadata: {
          archive_entry_path: like.archiveEntryPath,
          archive_order_key: buildArchiveOrderKey(like.partIndex, like.rowIndex),
          expanded_url: like.expandedUrl,
          archive_like_text_available: like.fullText !== null,
        },
      },
      participants: [
        {
          stableIdentityKey: primaryStableKey,
          roleKey: 'author',
        },
      ],
      relations: [],
      mediaReferences: [],
    };
  });
};

const buildDmConversationRecords = (input: {
  readonly conversations: readonly ParsedTwitterDmConversationChunk[];
  readonly conversationKind: 'direct' | 'group';
  readonly primaryAccountId: string;
  readonly identityState: IdentityResolverState;
  readonly archiveEntries: readonly string[];
  readonly mediaDirectory: string;
}): readonly DmConversationAccumulator[] => {
  const merged = input.conversations.reduce<Map<string, readonly ParsedTwitterDmConversationChunk[]>>(
    (accumulator, conversation) => {
      const existing = accumulator.get(conversation.conversationId) ?? [];
      accumulator.set(conversation.conversationId, [...existing, conversation]);
      return accumulator;
    },
    new Map<string, readonly ParsedTwitterDmConversationChunk[]>(),
  );

  return Array.from(merged.entries())
    .map(([conversationId, chunks]) =>
      buildConversationAccumulator({
        conversationId,
        conversationKind: input.conversationKind,
        chunks,
        primaryAccountId: input.primaryAccountId,
        identityState: input.identityState,
        archiveEntries: input.archiveEntries,
        mediaDirectory: input.mediaDirectory,
      }),
    )
    .sort((left, right) => left.conversationId.localeCompare(right.conversationId));
};

const buildConversationAccumulator = (input: {
  readonly conversationId: string;
  readonly conversationKind: 'direct' | 'group';
  readonly chunks: readonly ParsedTwitterDmConversationChunk[];
  readonly primaryAccountId: string;
  readonly identityState: IdentityResolverState;
  readonly archiveEntries: readonly string[];
  readonly mediaDirectory: string;
}): DmConversationAccumulator => {
  const mergedEntries = input.chunks
    .flatMap((chunk) => chunk.events)
    .slice()
    .sort(
      (left, right) =>
        left.sourceTimestamp.getTime() - right.sourceTimestamp.getTime() ||
        left.stableEntryId.localeCompare(right.stableEntryId),
    );
  const conversationParticipantAccountIds = collectConversationParticipantIds({
    conversationId: input.conversationId,
    conversationKind: input.conversationKind,
    entries: mergedEntries,
  });
  const messagePlans = buildDmMessagePlans({
    conversationId: input.conversationId,
    conversationKind: input.conversationKind,
    entries: mergedEntries,
  });
  const latestConversationName = mergedEntries
    .filter((entry) => entry.eventType === 'conversationNameUpdate')
    .map((entry) => readOptionalString(entry.payload.name))
    .filter((value): value is string => value !== undefined)
    .pop();
  const messageRecords = messagePlans
    .map((messagePlan, messageIndex) =>
      buildDmMessageRecord({
        conversationId: input.conversationId,
        event: messagePlan.event,
        messageIndex,
        archiveEntries: input.archiveEntries,
        mediaDirectory: input.mediaDirectory,
        identityState: input.identityState,
        participantAccountIds: messagePlan.participantAccountIds,
      }),
    );
  const eventRecords = mergedEntries
    .filter(
      (
        entry,
      ): entry is ParsedTwitterDmConversationChunk['events'][number] & {
        readonly eventType:
          | 'participantsJoin'
          | 'participantsLeave'
          | 'conversationNameUpdate'
          | 'joinConversation';
      } => entry.eventType !== 'messageCreate',
    )
    .map((entry, eventIndex) =>
      buildDmStructuralEventRecord({
        conversationId: input.conversationId,
        event: entry,
        eventIndex,
        identityState: input.identityState,
      }),
    );
  const transcriptUnits = [
    ...messageRecords.map((record) => {
      if (record.version.bodyText === null || record.authorStableIdentityKey === undefined) {
        return null;
      }

      return {
        unitKey: `dm_message:${record.externalId}`,
        sourceExternalId: record.externalId,
        sourceRecordTypeKey: 'twitter_dm_message' as const,
        speakerName: resolveIdentityDisplayLabel(
          input.identityState,
          record.authorStableIdentityKey,
        ),
        text: record.version.bodyText,
        startAt: record.version.startAt ?? new Date(0),
        endAt: record.version.endAt ?? new Date(0),
      };
    }),
    ...eventRecords
      .filter((record) => {
        const transcriptVisible =
          readOptionalObject(record.version.metadata.transcript)?.visible;
        return transcriptVisible !== false;
      })
      .map((record) => {
        if (record.version.bodyText === null || record.version.startAt === null) {
          return null;
        }

        return {
          unitKey: `dm_event:${record.externalId}`,
          sourceExternalId: record.externalId,
          sourceRecordTypeKey: 'twitter_dm_event' as const,
          speakerName: 'System',
          text: record.version.bodyText,
          startAt: record.version.startAt,
          endAt: record.version.endAt ?? record.version.startAt,
        };
      }),
  ]
    .filter((value): value is TwitterTranscriptUnitDraft => value !== null)
    .sort(
      (left, right) =>
        left.startAt.getTime() - right.startAt.getTime() ||
        left.unitKey.localeCompare(right.unitKey),
    );

  return {
    conversationId: input.conversationId,
    conversationKind: input.conversationKind,
    participantAccountIds: conversationParticipantAccountIds,
    latestConversationName,
    isPending: null,
    isStillParticipant: null,
    messageRecords,
    eventRecords,
    transcriptUnits,
  };
};

const buildDmMessageRecord = (input: {
  readonly conversationId: string;
  readonly event: DmConversationAccumulator['messageRecords'][number] extends never
    ? never
    : ParsedTwitterDmConversationChunk['events'][number];
  readonly messageIndex: number;
  readonly archiveEntries: readonly string[];
  readonly mediaDirectory: string;
  readonly identityState: IdentityResolverState;
  readonly participantAccountIds: readonly string[];
}): TwitterRecordDraft => {
  const payload = input.event.payload;
  const senderId = readRequiredString(payload.senderId, 'dm.messageCreate.senderId');
  const rawText = readOptionalString(payload.text) ?? '';
  const mediaUrls = readArray(payload.mediaUrls, 'dm.messageCreate.mediaUrls')
    .map((mediaValue, mediaIndex) =>
      readRequiredString(mediaValue, `dm.messageCreate.mediaUrls[${mediaIndex}]`),
    );
  const mediaUrlBasenames = new Set(mediaUrls.map((mediaUrl) => basename(mediaUrl)));
  const urls = readArray(payload.urls, 'dm.messageCreate.urls').map((urlValue, urlIndex) => {
    const urlObject = readOptionalObject(urlValue);

    if (urlObject === undefined) {
      throw new Error(`dm.messageCreate.urls[${urlIndex}] must be an object.`);
    }

    const token = readRequiredString(urlObject.url, `dm.messageCreate.urls[${urlIndex}].url`);
    const expanded = readOptionalString(urlObject.expanded);
    const display = readOptionalString(urlObject.display);

    return {
      token,
      replacement: isDmMediaUrlToken({
        token,
        expanded,
        display,
        mediaUrlBasenames,
      })
        ? '[media]'
        : expanded ?? display ?? token,
    };
  });
  const mediaReferences = resolveDmMediaReferences({
    recordExternalId: input.event.stableEntryId,
    mediaUrls,
    archiveEntries: input.archiveEntries,
    mediaDirectory: input.mediaDirectory,
  });
  const payloadMediaCount = mediaUrls.length;
  const resolvedMediaCount = mediaReferences.length;
  const normalizedText = normalizeTwitterBody({
    rawText:
      rawText.trim().length > 0
        ? rawText
        : payloadMediaCount > 0
          ? `[media x${payloadMediaCount}]`
          : '[empty message]',
    urlReplacements: [
      ...urls,
      ...mediaUrls.map((mediaUrl) => ({
        token: mediaUrl,
        replacement: '[media]',
      })),
    ],
  });
  const title = buildRecordTitle(normalizedText.normalizedText, 'DM message');
  const contentSignature = buildContentSignature({
    recordTypeKey: 'twitter_dm_message',
    normalizedBodyText: normalizedText.normalizedText,
    mediaReferences,
    normalizationVersion: TWITTER_NORMALIZATION_VERSION,
  });

  return {
    recordTypeKey: 'twitter_dm_message',
    modality: payloadMediaCount === 0 && resolvedMediaCount === 0 ? 'TEXT' : 'MIXED',
    externalId: input.event.stableEntryId,
    collectionExternalId: input.conversationId,
    authorStableIdentityKey: resolveStableIdentityKey(input.identityState, {
      accountId: senderId,
    }),
    occurredAt: input.event.sourceTimestamp,
    sourceOrderKey: buildTemporalSourceOrderKey(
      input.event.sourceTimestamp,
      input.event.stableEntryId,
    ),
    recordMetadata: {
      conversation_id: input.conversationId,
      participant_account_ids: input.participantAccountIds,
      media_count: payloadMediaCount,
      resolved_media_count: resolvedMediaCount,
    },
    version: {
      title,
      bodyText: normalizedText.normalizedText,
      startAt: input.event.sourceTimestamp,
      endAt: input.event.sourceTimestamp,
      metadata: {
        normalization_version: TWITTER_NORMALIZATION_VERSION,
        normalization_steps: normalizedText.normalizationSteps,
        raw_text_sha256: sha256Hex(rawText),
        normalized_text_sha256: sha256Hex(normalizedText.normalizedText),
        reactions: payload.reactions,
        edit_history: payload.editHistory,
        url_count: urls.length,
        media_count: payloadMediaCount,
        resolved_media_count: resolvedMediaCount,
        content_signature_v1: contentSignature,
      },
      contentSignature,
    },
    rawItem: {
      rawTypeKey: 'twitter_dm_message',
      sourcePath: input.event.sourcePath,
      externalId: input.event.stableEntryId,
      sourceTimestamp: input.event.sourceTimestamp,
      payloadJson: payload,
      textPayload: rawText,
      metadata: {
        event_type: input.event.eventType,
      },
    },
    participants: dedupeParticipants([
      {
        stableIdentityKey: resolveStableIdentityKey(input.identityState, {
          accountId: senderId,
        }),
        roleKey: 'author',
      },
      ...input.participantAccountIds
        .filter((participantAccountId) => participantAccountId !== senderId)
        .map((participantAccountId) => ({
          stableIdentityKey: resolveStableIdentityKey(input.identityState, {
            accountId: participantAccountId,
          }),
          roleKey: 'participant',
        })),
    ]),
    relations: [],
    mediaReferences,
  };
};

const buildDmStructuralEventRecord = (input: {
  readonly conversationId: string;
  readonly event: ParsedTwitterDmConversationChunk['events'][number] & {
    readonly eventType:
      | 'participantsJoin'
      | 'participantsLeave'
      | 'conversationNameUpdate'
      | 'joinConversation';
  };
  readonly eventIndex: number;
  readonly identityState: IdentityResolverState;
}): TwitterRecordDraft => {
  const payload = input.event.payload;
  const rendered = renderDmStructuralEvent({
    eventType: input.event.eventType,
    payload,
    identityState: input.identityState,
  });
  const authorStableIdentityKey = (() => {
    const initiatingUserId = readOptionalString(payload.initiatingUserId);
    return initiatingUserId === undefined
      ? undefined
      : resolveStableIdentityKey(input.identityState, {
          accountId: initiatingUserId,
        });
  })();
  const contentSignature = buildContentSignature({
    recordTypeKey: 'twitter_dm_event',
    normalizedBodyText: rendered.bodyText,
    mediaReferences: [],
    normalizationVersion: TWITTER_NORMALIZATION_VERSION,
  });

  return {
    recordTypeKey: 'twitter_dm_event',
    modality: 'TEXT',
    externalId: `${input.conversationId}:${input.event.stableEntryId}`,
    collectionExternalId: input.conversationId,
    authorStableIdentityKey,
    occurredAt: input.event.sourceTimestamp,
    sourceOrderKey: buildTemporalSourceOrderKey(
      input.event.sourceTimestamp,
      `${input.event.eventType}:${input.event.stableEntryId}`,
    ),
    recordMetadata: {
      conversation_id: input.conversationId,
      dm_event_type: input.event.eventType,
    },
    version: {
      title: buildRecordTitle(rendered.bodyText, 'DM event'),
      bodyText: rendered.bodyText,
      startAt: input.event.sourceTimestamp,
      endAt: input.event.sourceTimestamp,
      metadata: {
        transcript: {
          visible: rendered.transcriptVisible,
        },
        payload,
        content_signature_v1: contentSignature,
      },
      contentSignature,
    },
    rawItem: {
      rawTypeKey: 'twitter_dm_event',
      sourcePath: input.event.sourcePath,
      externalId: `${input.conversationId}:${input.event.stableEntryId}`,
      sourceTimestamp: input.event.sourceTimestamp,
      payloadJson: payload,
      textPayload: rendered.bodyText,
      metadata: {
        event_type: input.event.eventType,
      },
    },
    participants: [
      ...(authorStableIdentityKey === undefined
        ? []
        : [
            {
              stableIdentityKey: authorStableIdentityKey,
              roleKey: 'author',
            },
          ]),
      ...rendered.participantStableKeys.map((stableIdentityKey) => ({
        stableIdentityKey,
        roleKey: 'participant',
      })),
    ],
    relations: [],
    mediaReferences: [],
  };
};

const buildMessageEventRecords = (input: {
  readonly messageEvents: readonly ParsedTwitterMessageEvent[];
  readonly identityState: IdentityResolverState;
  readonly conversationById: ReadonlyMap<string, DmConversationAccumulator>;
  readonly directConversationIdByParticipantSet: ReadonlyMap<string, string>;
}): readonly TwitterRecordDraft[] =>
  input.messageEvents.map((messageEvent) => {
    const resolvedConversationExternalId = resolveMessageEventConversationExternalId({
      messageEvent,
      conversationById: input.conversationById,
      directConversationIdByParticipantSet: input.directConversationIdByParticipantSet,
    });
    const detailKey = Object.keys(messageEvent.detail)[0] ?? 'unknown';
    const bodyText =
      detailKey === 'markConversationReadEvent'
        ? `${resolveIdentityDisplayLabel(
            input.identityState,
            resolveStableIdentityKey(input.identityState, {
              accountId: messageEvent.senderId,
            }),
          )} marked the conversation as read`
        : `DM sidecar event: ${detailKey}`;
    const contentSignature = buildContentSignature({
      recordTypeKey: 'twitter_dm_event',
      normalizedBodyText: bodyText,
      mediaReferences: [],
      normalizationVersion: TWITTER_NORMALIZATION_VERSION,
    });
    const conversationParticipantAccountIds =
      input.conversationById.get(resolvedConversationExternalId)?.participantAccountIds ?? [];

    return {
      recordTypeKey: 'twitter_dm_event',
      modality: 'TEXT',
      externalId: `message_event:${messageEvent.stableEntryId}`,
      collectionExternalId: resolvedConversationExternalId,
      authorStableIdentityKey: resolveStableIdentityKey(input.identityState, {
        accountId: messageEvent.senderId,
      }),
      occurredAt: messageEvent.createdAt,
      sourceOrderKey: buildTemporalSourceOrderKey(
        messageEvent.createdAt,
        `message_event:${messageEvent.stableEntryId}`,
      ),
      recordMetadata: {
        conversation_id: resolvedConversationExternalId,
        raw_conversation_id: messageEvent.conversationId,
        sidecar_detail_key: detailKey,
        canonicalized_from_message_event: true,
        conversation_known:
          input.conversationById.get(resolvedConversationExternalId) !== undefined,
      },
      version: {
        title: buildRecordTitle(bodyText, 'DM sidecar event'),
        bodyText,
        startAt: messageEvent.createdAt,
        endAt: messageEvent.createdAt,
        metadata: {
          payload: messageEvent.payload,
          detail: messageEvent.detail,
          transcript: {
            visible: false,
          },
          content_signature_v1: contentSignature,
        },
        contentSignature,
      },
      rawItem: {
        rawTypeKey: 'twitter_message_event',
        sourcePath: messageEvent.sourcePath,
        externalId: messageEvent.stableEntryId,
        sourceTimestamp: messageEvent.createdAt,
        payloadJson: messageEvent.payload,
        textPayload: bodyText,
        metadata: {
          archive_entry_path: messageEvent.archiveEntryPath,
          raw_conversation_id: messageEvent.conversationId,
          normalized_conversation_id: resolvedConversationExternalId,
        },
      },
      participants: dedupeParticipants([
        {
          stableIdentityKey: resolveStableIdentityKey(input.identityState, {
            accountId: messageEvent.senderId,
          }),
          roleKey: 'author',
        },
        ...conversationParticipantAccountIds
          .filter((participantAccountId) => participantAccountId !== messageEvent.senderId)
          .map((participantAccountId) => ({
            stableIdentityKey: resolveStableIdentityKey(input.identityState, {
              accountId: participantAccountId,
            }),
            roleKey: 'participant',
          })),
      ]),
      relations: [],
      mediaReferences: [],
    };
  });

const buildTranscriptRecord = (input: {
  readonly conversation: DmConversationAccumulator;
  readonly identityState: IdentityResolverState;
}): TwitterRecordDraft => {
  const sortedUnits = input.conversation.transcriptUnits
    .slice()
    .sort(
      (left, right) =>
        left.startAt.getTime() - right.startAt.getTime() ||
        left.unitKey.localeCompare(right.unitKey),
    );
  const transcriptBody = sortedUnits
    .map((unit) => `${unit.speakerName}: ${unit.text}`)
    .join('\n');
  const startAt = sortedUnits[0]?.startAt ?? null;
  const endAt = sortedUnits[sortedUnits.length - 1]?.endAt ?? startAt;
  const title =
    input.conversation.latestConversationName ??
    buildConversationFallbackTitle({
      participantAccountIds: input.conversation.participantAccountIds,
      identityState: input.identityState,
    });
  const contentSignature = buildContentSignature({
    recordTypeKey: 'twitter_dm_transcript',
    normalizedBodyText: transcriptBody,
    mediaReferences: [],
    normalizationVersion: TWITTER_NORMALIZATION_VERSION,
    chunkingVersion: TWITTER_DM_CHUNKING_VERSION,
    tokenCounterKey: ESTIMATED_TOKEN_COUNTER_STAMP.tokenCounterKey,
    vectorizationVersion: VECTORIZATION_VERSION,
  });

  return {
    recordTypeKey: 'twitter_dm_transcript',
    modality: 'TEXT',
    externalId: `dm_transcript:${input.conversation.conversationId}`,
    collectionExternalId: input.conversation.conversationId,
    occurredAt: startAt,
    sourceOrderKey:
      sortedUnits.length === 0
        ? null
        : buildTemporalSourceOrderKey(sortedUnits[0].startAt, 'transcript'),
    recordMetadata: {
      conversation_id: input.conversation.conversationId,
      conversation_kind: input.conversation.conversationKind,
      message_count: input.conversation.messageRecords.length,
      event_count: input.conversation.eventRecords.length,
    },
    version: {
      title,
      bodyText: transcriptBody,
      startAt,
      endAt,
      metadata: {
        normalization_version: TWITTER_NORMALIZATION_VERSION,
        transcript_unit_count: sortedUnits.length,
        content_signature_v1: contentSignature,
      },
      contentSignature,
    },
    participants: input.conversation.participantAccountIds.map((accountId) => ({
      stableIdentityKey: resolveStableIdentityKey(input.identityState, {
        accountId,
      }),
      roleKey: 'participant',
    })),
    relations: [],
    mediaReferences: [],
    transcriptUnits: sortedUnits,
  };
};

const buildCollectionDrafts = (input: {
  readonly conversations: readonly DmConversationAccumulator[];
  readonly identityState: IdentityResolverState;
  readonly primaryAccountId: string;
}): readonly TwitterCollectionDraft[] =>
  input.conversations.map((conversation) => ({
    externalId: conversation.conversationId,
    collectionTypeKey: 'twitter_dm_conversation',
    title:
      conversation.latestConversationName ??
      buildConversationFallbackTitle({
        participantAccountIds:
          conversation.conversationKind === 'direct'
            ? conversation.participantAccountIds.filter(
                (accountId) => accountId !== input.primaryAccountId,
              )
            : conversation.participantAccountIds,
        identityState: input.identityState,
      }),
    isPending: conversation.isPending,
    isStillParticipant: conversation.isStillParticipant,
    participantStableKeys: conversation.participantAccountIds.map((accountId) =>
      resolveStableIdentityKey(input.identityState, { accountId }),
    ),
    metadata: {
      conversation_kind: conversation.conversationKind,
      participant_account_ids: conversation.participantAccountIds,
      latest_conversation_name: conversation.latestConversationName,
    },
  }));

const collectConversationParticipantIds = (input: {
  readonly conversationId: string;
  readonly conversationKind: 'direct' | 'group';
  readonly entries: readonly ParsedTwitterDmConversationEntry[];
}): readonly string[] => {
  const fromConversationId = resolveConversationSeedParticipantAccountIds({
    conversationId: input.conversationId,
    conversationKind: input.conversationKind,
  });

  const participantSet = input.entries.reduce<Set<string>>((accumulator, entry) => {
    if (entry.eventType === 'messageCreate') {
      const senderId = readOptionalString(entry.payload.senderId);
      const recipientId = readOptionalString(entry.payload.recipientId);

      if (senderId !== undefined) {
        accumulator.add(senderId);
      }

      if (recipientId !== undefined) {
        accumulator.add(recipientId);
      }
    }

    if (entry.eventType === 'participantsJoin') {
      const initiatingUserId = readOptionalString(entry.payload.initiatingUserId);

      if (initiatingUserId !== undefined) {
        accumulator.add(initiatingUserId);
      }

      readArray(entry.payload.userIds, 'participantsJoin.userIds').forEach((userId, index) => {
        accumulator.add(readRequiredString(userId, `participantsJoin.userIds[${index}]`));
      });
    }

    if (entry.eventType === 'participantsLeave') {
      readArray(entry.payload.userIds, 'participantsLeave.userIds').forEach((userId, index) => {
        accumulator.add(readRequiredString(userId, `participantsLeave.userIds[${index}]`));
      });
    }

    if (entry.eventType === 'joinConversation') {
      const initiatingUserId = readOptionalString(entry.payload.initiatingUserId);

      if (initiatingUserId !== undefined) {
        accumulator.add(initiatingUserId);
      }

      readArray(
        entry.payload.participantsSnapshot,
        'joinConversation.participantsSnapshot',
      ).forEach((userId, index) => {
        accumulator.add(
          readRequiredString(userId, `joinConversation.participantsSnapshot[${index}]`),
        );
      });
    }

    if (entry.eventType === 'conversationNameUpdate') {
      const initiatingUserId = readOptionalString(entry.payload.initiatingUserId);

      if (initiatingUserId !== undefined) {
        accumulator.add(initiatingUserId);
      }
    }

    return accumulator;
  }, new Set<string>(fromConversationId));

  return Array.from(participantSet).sort(compareNumericStringLike);
};

const buildDmMessagePlans = (input: {
  readonly conversationId: string;
  readonly conversationKind: 'direct' | 'group';
  readonly entries: readonly ParsedTwitterDmConversationEntry[];
}): readonly DmMessagePlan[] =>
  input.entries.reduce<{
    readonly activeParticipantAccountIds: readonly string[];
    readonly messagePlans: readonly DmMessagePlan[];
  }>(
    (accumulator, entry) => {
      if (isDmMessageEntry(entry)) {
        const participantAccountIds = resolveDmMessageParticipantAccountIds({
          conversationId: input.conversationId,
          conversationKind: input.conversationKind,
          currentParticipantAccountIds: accumulator.activeParticipantAccountIds,
          messageEntry: entry,
        });

        return {
          activeParticipantAccountIds: participantAccountIds,
          messagePlans: [
            ...accumulator.messagePlans,
            {
              event: entry,
              participantAccountIds,
            },
          ],
        };
      }

      if (!isDmStructuralEntry(entry)) {
        throw new Error(`Unsupported DM conversation event type "${entry.eventType}".`);
      }

      return {
        activeParticipantAccountIds: resolveNextDmConversationParticipantAccountIds({
          conversationId: input.conversationId,
          conversationKind: input.conversationKind,
          currentParticipantAccountIds: accumulator.activeParticipantAccountIds,
          entry,
        }),
        messagePlans: accumulator.messagePlans,
      };
    },
    {
      activeParticipantAccountIds: resolveConversationSeedParticipantAccountIds({
        conversationId: input.conversationId,
        conversationKind: input.conversationKind,
      }),
      messagePlans: [],
    },
  ).messagePlans;

const resolveDmMessageParticipantAccountIds = (input: {
  readonly conversationId: string;
  readonly conversationKind: 'direct' | 'group';
  readonly currentParticipantAccountIds: readonly string[];
  readonly messageEntry: DmMessagePlan['event'];
}): readonly string[] =>
  mergeParticipantAccountIds([
    ...resolveConversationSeedParticipantAccountIds({
      conversationId: input.conversationId,
      conversationKind: input.conversationKind,
    }),
    ...input.currentParticipantAccountIds,
    readOptionalString(input.messageEntry.payload.senderId),
    readOptionalString(input.messageEntry.payload.recipientId),
  ]);

const resolveNextDmConversationParticipantAccountIds = (input: {
  readonly conversationId: string;
  readonly conversationKind: 'direct' | 'group';
  readonly currentParticipantAccountIds: readonly string[];
  readonly entry: DmStructuralEntry;
}): readonly string[] => {
  const seedParticipantAccountIds = resolveConversationSeedParticipantAccountIds({
    conversationId: input.conversationId,
    conversationKind: input.conversationKind,
  });

  if (input.entry.eventType === 'participantsJoin') {
    return mergeParticipantAccountIds([
      ...seedParticipantAccountIds,
      ...input.currentParticipantAccountIds,
      readOptionalString(input.entry.payload.initiatingUserId),
      ...readArray(input.entry.payload.userIds, 'participantsJoin.userIds').map(
        (userId, index) =>
          readRequiredString(userId, `participantsJoin.userIds[${index}]`),
      ),
    ]);
  }

  if (input.entry.eventType === 'participantsLeave') {
    return removeParticipantAccountIds({
      participantAccountIds: mergeParticipantAccountIds([
        ...seedParticipantAccountIds,
        ...input.currentParticipantAccountIds,
      ]),
      removedAccountIds: readArray(input.entry.payload.userIds, 'participantsLeave.userIds').map(
        (userId, index) =>
          readRequiredString(userId, `participantsLeave.userIds[${index}]`),
      ),
    });
  }

  if (input.entry.eventType === 'joinConversation') {
    return mergeParticipantAccountIds([
      ...seedParticipantAccountIds,
      readOptionalString(input.entry.payload.initiatingUserId),
      ...readArray(
        input.entry.payload.participantsSnapshot,
        'joinConversation.participantsSnapshot',
      ).map((userId, index) =>
        readRequiredString(userId, `joinConversation.participantsSnapshot[${index}]`),
      ),
    ]);
  }

  return mergeParticipantAccountIds([
    ...seedParticipantAccountIds,
    ...input.currentParticipantAccountIds,
    readOptionalString(input.entry.payload.initiatingUserId),
  ]);
};

const resolveConversationSeedParticipantAccountIds = (input: {
  readonly conversationId: string;
  readonly conversationKind: 'direct' | 'group';
}): readonly string[] =>
  input.conversationKind === 'direct'
    ? input.conversationId
        .split('-')
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
        .sort(compareNumericStringLike)
    : [];

const mergeParticipantAccountIds = (
  participantAccountIds: readonly (string | undefined)[],
): readonly string[] =>
  Array.from(
    new Set(
      participantAccountIds.filter(
        (participantAccountId): participantAccountId is string =>
          participantAccountId !== undefined && participantAccountId.length > 0,
      ),
    ),
  ).sort(compareNumericStringLike);

const removeParticipantAccountIds = (input: {
  readonly participantAccountIds: readonly string[];
  readonly removedAccountIds: readonly string[];
}): readonly string[] => {
  const removedAccountIds = new Set(input.removedAccountIds);

  return input.participantAccountIds.filter(
    (participantAccountId) => !removedAccountIds.has(participantAccountId),
  );
};

const isDmMessageEntry = (
  entry: ParsedTwitterDmConversationEntry,
): entry is DmMessagePlan['event'] => entry.eventType === 'messageCreate';

const isDmStructuralEntry = (
  entry: ParsedTwitterDmConversationEntry,
): entry is DmStructuralEntry => entry.eventType !== 'messageCreate';

const collectIdentityEvidence = (input: {
  readonly state: IdentityResolverState;
  readonly accountId: string;
  readonly accountUsername: string;
  readonly tweets: readonly ParsedTwitterTweet[];
  readonly noteTweets: readonly ParsedTwitterNoteTweet[];
  readonly directMessages: readonly ParsedTwitterDmConversationChunk[];
  readonly directMessagesGroup: readonly ParsedTwitterDmConversationChunk[];
  readonly messageEvents: readonly ParsedTwitterMessageEvent[];
  readonly archive: TwitterLoadedArchive;
}): IdentityResolverState => {
  const withTweetEvidence = input.tweets.reduce<IdentityResolverState>(
    (state, tweet) => {
      const mentionState = tweet.mentions.reduce<IdentityResolverState>(
        (mentionAccumulator, mention) =>
          registerIdentityEvidence(mentionAccumulator, {
            accountId: mention.accountId,
            username: mention.username,
            displayName: mention.displayName,
            profileUrl:
              mention.username === undefined
                ? undefined
                : buildUsernameProfileUrl(mention.username),
            metadata: {
              evidence_types: ['tweet_mention'],
            },
          }),
        state,
      );

      return tweet.inReplyToUserId === undefined && tweet.inReplyToScreenName === undefined
        ? mentionState
        : registerIdentityEvidence(mentionState, {
            accountId: tweet.inReplyToUserId,
            username: tweet.inReplyToScreenName,
            profileUrl:
              tweet.inReplyToScreenName === undefined
                ? undefined
                : buildUsernameProfileUrl(tweet.inReplyToScreenName),
            metadata: {
              evidence_types: ['tweet_reply_target'],
            },
          });
    },
    input.state,
  );
  const withNoteTweetEvidence = input.noteTweets.reduce<IdentityResolverState>(
    (state, noteTweet) =>
      noteTweet.mentions.reduce<IdentityResolverState>(
        (accumulator, mention) =>
          registerIdentityEvidence(accumulator, {
            username: mention.username,
            profileUrl: buildUsernameProfileUrl(mention.username),
            metadata: {
              evidence_types: ['note_tweet_mention'],
            },
          }),
        state,
      ),
    withTweetEvidence,
  );
  const withDirectMessageConversationEvidence = input.directMessages.reduce<
    IdentityResolverState
  >((state, conversation) => {
    return conversation.conversationId
      .split(/[-]/u)
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
      .reduce<IdentityResolverState>(
        (accumulator, accountId) =>
          registerIdentityEvidence(accumulator, {
            accountId,
            metadata: {
              evidence_types: ['dm_conversation_id'],
            },
          }),
        state,
      );
  }, withNoteTweetEvidence);
  const withDmEvidence = [...input.directMessages, ...input.directMessagesGroup].reduce<
    IdentityResolverState
  >((state, conversation) => {
    return conversation.events.reduce<IdentityResolverState>((accumulator, entry) => {
      const senderId = readOptionalString(entry.payload.senderId);
      const recipientId = readOptionalString(entry.payload.recipientId);
      const initiatingUserId = readOptionalString(entry.payload.initiatingUserId);

      const withSender =
        senderId === undefined
          ? accumulator
          : registerIdentityEvidence(accumulator, {
              accountId: senderId,
              metadata: {
                evidence_types: ['dm_sender'],
              },
            });
      const withRecipient =
        recipientId === undefined
          ? withSender
          : registerIdentityEvidence(withSender, {
              accountId: recipientId,
              metadata: {
                evidence_types: ['dm_recipient'],
              },
            });
      const withInitiator =
        initiatingUserId === undefined
          ? withRecipient
          : registerIdentityEvidence(withRecipient, {
              accountId: initiatingUserId,
              metadata: {
                evidence_types: ['dm_initiator'],
              },
            });

      return [
        ...readArray(entry.payload.userIds, 'dm.userIds'),
        ...readArray(entry.payload.participantsSnapshot, 'dm.participantsSnapshot'),
      ].reduce<IdentityResolverState>(
        (participantAccumulator, participantId, participantIndex) =>
          registerIdentityEvidence(participantAccumulator, {
            accountId: readRequiredString(
              participantId,
              `dm.participantIds[${participantIndex}]`,
            ),
            metadata: {
              evidence_types: ['dm_participant'],
            },
          }),
        withInitiator,
      );
    }, state);
  }, withDirectMessageConversationEvidence);
  const withMessageEventEvidence = input.messageEvents.reduce<IdentityResolverState>(
    (state, messageEvent) =>
      registerIdentityEvidence(state, {
        accountId: messageEvent.senderId,
        metadata: {
          evidence_types: ['message_event_sender'],
        },
      }),
    withDmEvidence,
  );

  return buildIdentityEvidenceFromSidecars(input.archive, withMessageEventEvidence);
};

const buildIdentityEvidenceFromSidecars = (
  archive: TwitterLoadedArchive,
  state: IdentityResolverState,
): IdentityResolverState => {
  const sidecarSpecs = [
    {
      datasetKey: 'follower',
      wrapperKey: 'follower',
      evidenceType: 'follower',
    },
    {
      datasetKey: 'following',
      wrapperKey: 'following',
      evidenceType: 'following',
    },
    {
      datasetKey: 'block',
      wrapperKey: 'blocking',
      evidenceType: 'blocked',
    },
    {
      datasetKey: 'mute',
      wrapperKey: 'muting',
      evidenceType: 'muted',
    },
  ] as const;

  return sidecarSpecs.reduce<IdentityResolverState>(
    (accumulator, sidecar) =>
      archive.datasets[sidecar.datasetKey].flatMap((part) => part.rows).reduce<IdentityResolverState>(
        (datasetAccumulator, rowValue, rowIndex) => {
          const wrapper = readOptionalObject(
            readOptionalObject(rowValue)?.[sidecar.wrapperKey],
          );

          if (wrapper === undefined) {
            throw new Error(
              `Twitter dataset ${sidecar.datasetKey} row ${rowIndex} is missing wrapper ${sidecar.wrapperKey}.`,
            );
          }

          return registerIdentityEvidence(datasetAccumulator, {
            accountId: readRequiredString(
              wrapper.accountId,
              `${sidecar.datasetKey}[${rowIndex}].${sidecar.wrapperKey}.accountId`,
            ),
            profileUrl: readOptionalString(wrapper.userLink),
            metadata: {
              evidence_types: [sidecar.evidenceType],
            },
          });
        },
        accumulator,
      ),
    state,
  );
};

const buildIdentitySidecarRawItems = (
  archive: TwitterLoadedArchive,
): readonly TwitterRawItemDraft[] => {
  const datasets = [
    ['follower', archive.datasets.follower],
    ['following', archive.datasets.following],
    ['block', archive.datasets.block],
    ['mute', archive.datasets.mute],
    ['screen_name_change', archive.datasets.screenNameChange],
    ['verified', archive.datasets.verified],
    ['phone_number', archive.datasets.phoneNumber],
    ['email_address_change', archive.datasets.emailAddressChange],
  ] as const;

  return datasets.flatMap(([rawTypeKey, parts]) =>
    parts.flatMap((part) =>
      part.rows.map((rowValue, rowIndex) => ({
        rawTypeKey: `twitter_${rawTypeKey}`,
        sourcePath: `${part.archiveEntryPath}#row:${rowIndex}`,
        payloadJson: rowValue,
        metadata: {
          archive_entry_path: part.archiveEntryPath,
        },
      })),
    ),
  );
};

const buildEvidenceRawItems = (input: {
  readonly archive: TwitterLoadedArchive;
  readonly account: ParsedTwitterAccount;
}): readonly TwitterRawItemDraft[] => [
  ...buildSingletonEvidenceDatasetRawItems({
    rawTypeKey: 'twitter_account',
    parts: input.archive.datasets.account,
    externalId: input.account.accountId,
    sourceTimestamp: input.account.createdAt,
    archiveGenerationDate: input.archive.manifest.archiveInfo.generationDate,
  }),
  ...buildSingletonEvidenceDatasetRawItems({
    rawTypeKey: 'twitter_profile',
    parts: input.archive.datasets.profile,
    archiveGenerationDate: input.archive.manifest.archiveInfo.generationDate,
  }),
];

const buildSingletonEvidenceDatasetRawItems = (input: {
  readonly rawTypeKey: string;
  readonly parts: TwitterLoadedArchive['datasets']['account'];
  readonly externalId?: string;
  readonly sourceTimestamp?: Date;
  readonly archiveGenerationDate: string;
}): readonly TwitterRawItemDraft[] =>
  input.parts.flatMap((part) =>
    part.rows.map((rowValue, rowIndex) => ({
      rawTypeKey: input.rawTypeKey,
      sourcePath: `${part.archiveEntryPath}#row:${rowIndex}`,
      externalId: input.externalId,
      sourceTimestamp: input.sourceTimestamp,
      payloadJson: rowValue,
      metadata: {
        archive_entry_path: part.archiveEntryPath,
        archive_generation_date: input.archiveGenerationDate,
      },
    })),
  );

const createIdentityResolverState = (): IdentityResolverState => ({
  byStableKey: new Map<string, IdentityAccumulator>(),
  stableKeyByAccountId: new Map<string, string>(),
  stableKeyByUsername: new Map<string, string>(),
  ambiguousUsernames: new Set<string>(),
});

const registerIdentityEvidence = (
  state: IdentityResolverState,
  evidence: {
    readonly accountId?: string;
    readonly username?: string;
    readonly displayName?: string;
    readonly profileUrl?: string;
    readonly isPrimaryUser?: boolean;
    readonly metadata?: Record<string, unknown>;
  },
): IdentityResolverState => {
  const normalizedUsername = normalizeOptionalHandle(evidence.username);
  const usernameIsAmbiguous =
    normalizedUsername !== undefined && state.ambiguousUsernames.has(normalizedUsername);
  const existingByAccountId =
    evidence.accountId === undefined
      ? undefined
      : state.stableKeyByAccountId.get(evidence.accountId);
  const existingByUsername =
    normalizedUsername === undefined || usernameIsAmbiguous
      ? undefined
      : state.stableKeyByUsername.get(normalizedUsername);
  const existingUsernameIdentity =
    existingByUsername === undefined
      ? undefined
      : state.byStableKey.get(existingByUsername);
  const hasConflictingUsernameAccount =
    evidence.accountId !== undefined &&
    existingUsernameIdentity?.accountId !== undefined &&
    existingUsernameIdentity.accountId !== evidence.accountId;
  const resolvedStableKey =
    existingByAccountId ??
    (hasConflictingUsernameAccount ? undefined : existingByUsername) ??
    resolveNewStableKey(evidence.accountId, normalizedUsername, evidence.isPrimaryUser);
  const accumulator = state.byStableKey.get(resolvedStableKey);
  const merged = mergeIdentityAccumulator(accumulator, {
    stableKey: resolvedStableKey,
    accountId: evidence.accountId,
    username: normalizedUsername,
    displayName: evidence.displayName,
    profileUrl: evidence.profileUrl,
    isPrimaryUser: evidence.isPrimaryUser ?? false,
    metadata: evidence.metadata ?? {},
  });
  const nextByStableKey = new Map(state.byStableKey).set(resolvedStableKey, merged);
  const nextByAccountId =
    evidence.accountId === undefined
      ? new Map(state.stableKeyByAccountId)
      : new Map(state.stableKeyByAccountId).set(evidence.accountId, resolvedStableKey);
  const nextByUsername =
    normalizedUsername === undefined
      ? new Map(state.stableKeyByUsername)
      : hasConflictingUsernameAccount || usernameIsAmbiguous
        ? deleteFromMap(state.stableKeyByUsername, normalizedUsername)
        : new Map(state.stableKeyByUsername).set(normalizedUsername, resolvedStableKey);
  const nextAmbiguousUsernames =
    normalizedUsername === undefined
      ? new Set(state.ambiguousUsernames)
      : hasConflictingUsernameAccount || usernameIsAmbiguous
        ? new Set(state.ambiguousUsernames).add(normalizedUsername)
        : new Set(state.ambiguousUsernames);
  const mergedState = {
    byStableKey: nextByStableKey,
    stableKeyByAccountId: nextByAccountId,
    stableKeyByUsername: nextByUsername,
    ambiguousUsernames: nextAmbiguousUsernames,
  };

  if (
    existingByAccountId !== undefined &&
    existingByUsername !== undefined &&
    existingByAccountId !== existingByUsername
  ) {
    return canMergeIdentityKeys(mergedState, existingByAccountId, existingByUsername)
      ? mergeIdentityKeys(mergedState, existingByAccountId, existingByUsername)
      : mergedState;
  }

  return mergedState;
};

const mergeIdentityKeys = (
  state: IdentityResolverState,
  leftKey: string,
  rightKey: string,
): IdentityResolverState => {
  const left = state.byStableKey.get(leftKey);
  const right = state.byStableKey.get(rightKey);

  if (left === undefined || right === undefined || leftKey === rightKey) {
    return state;
  }

  const preferredStableKey = left.accountId !== undefined ? leftKey : rightKey;
  const merged = mergeIdentityAccumulator(
    preferredStableKey === leftKey ? left : right,
    preferredStableKey === leftKey ? right : left,
  );
  const nextByStableKey = new Map(state.byStableKey);
  nextByStableKey.set(preferredStableKey, merged);
  nextByStableKey.delete(preferredStableKey === leftKey ? rightKey : leftKey);

  const nextByAccountId = Array.from(state.stableKeyByAccountId.entries()).reduce<
    Map<string, string>
  >(
    (accumulator, [accountId, stableKey]) =>
      accumulator.set(
        accountId,
        stableKey === rightKey || stableKey === leftKey ? preferredStableKey : stableKey,
      ),
    new Map<string, string>(),
  );
  const nextByUsername = Array.from(state.stableKeyByUsername.entries()).reduce<
    Map<string, string>
  >(
    (accumulator, [username, stableKey]) =>
      accumulator.set(
        username,
        stableKey === rightKey || stableKey === leftKey ? preferredStableKey : stableKey,
      ),
    new Map<string, string>(),
  );

  return {
    byStableKey: nextByStableKey,
    stableKeyByAccountId: nextByAccountId,
    stableKeyByUsername: nextByUsername,
    ambiguousUsernames: state.ambiguousUsernames,
  };
};

const canMergeIdentityKeys = (
  state: IdentityResolverState,
  leftKey: string,
  rightKey: string,
): boolean => {
  const left = state.byStableKey.get(leftKey);
  const right = state.byStableKey.get(rightKey);

  if (left === undefined || right === undefined) {
    return false;
  }

  return (
    left.accountId === undefined ||
    right.accountId === undefined ||
    left.accountId === right.accountId
  );
};

const deleteFromMap = <TKey, TValue>(
  input: ReadonlyMap<TKey, TValue>,
  key: TKey,
): Map<TKey, TValue> => {
  const next = new Map(input);
  next.delete(key);
  return next;
};

const mergeIdentityAccumulator = (
  current: IdentityAccumulator | undefined,
  incoming: IdentityAccumulator,
): IdentityAccumulator => {
  if (current === undefined) {
    return incoming;
  }

  return {
    stableKey: current.stableKey,
    accountId: current.accountId ?? incoming.accountId,
    username: current.username ?? incoming.username,
    displayName: choosePreferredDisplayName(current.displayName, incoming.displayName),
    profileUrl: current.profileUrl ?? incoming.profileUrl,
    isPrimaryUser: current.isPrimaryUser || incoming.isPrimaryUser,
    metadata: mergeMetadata(current.metadata, incoming.metadata),
  };
};

const mergeMetadata = (
  left: Record<string, unknown>,
  right: Record<string, unknown>,
): Record<string, unknown> =>
  Object.keys({ ...left, ...right })
    .sort((a, b) => a.localeCompare(b))
    .reduce<Record<string, unknown>>((accumulator, key) => {
      const leftValue = left[key];
      const rightValue = right[key];

      if (Array.isArray(leftValue) || Array.isArray(rightValue)) {
        const mergedValues = [
          ...toMetadataValueArray(leftValue),
          ...toMetadataValueArray(rightValue),
        ]
          .filter((value) => value !== undefined)
          .map((value) => JSON.stringify(value));

        return {
          ...accumulator,
          [key]: Array.from(new Set(mergedValues)).map((value) => JSON.parse(value) as unknown),
        };
      }

      return {
        ...accumulator,
        [key]: rightValue ?? leftValue,
      };
    }, {});

const choosePreferredDisplayName = (
  left: string | undefined,
  right: string | undefined,
): string | undefined => {
  if (left === undefined) {
    return right;
  }

  if (right === undefined) {
    return left;
  }

  return right.length > left.length ? right : left;
};

const resolveNewStableKey = (
  accountId: string | undefined,
  username: string | undefined,
  isPrimaryUser: boolean | undefined,
): string => {
  if (isPrimaryUser) {
    return PRIMARY_USER_STABLE_KEY;
  }

  if (accountId !== undefined) {
    return `account:${accountId}`;
  }

  if (username !== undefined) {
    return resolveUsernameStableKey(username);
  }

  return `identity:${createHash('sha256')
    .update(JSON.stringify({ accountId, username, isPrimaryUser }))
    .digest('hex')
    .slice(0, 16)}`;
};

const toIdentityDraft = (accumulator: IdentityAccumulator): TwitterIdentityDraft => ({
  stableKey: accumulator.stableKey,
  externalId:
    accumulator.accountId ??
    resolveUsernameStableKey(accumulator.username ?? accumulator.stableKey),
  accountId: accumulator.accountId,
  username: accumulator.username,
  displayName:
    accumulator.displayName ??
    (accumulator.username === undefined ? undefined : `@${accumulator.username}`) ??
    accumulator.accountId,
  profileUrl:
    accumulator.profileUrl ??
    (accumulator.username === undefined
      ? undefined
      : buildUsernameProfileUrl(accumulator.username)),
  isPrimaryUser: accumulator.isPrimaryUser,
  metadata: accumulator.metadata,
});

const resolveUsernameStableKey = (username: string): string => `username:${username}`;

const resolveStableIdentityKey = (
  state: IdentityResolverState,
  value: {
    readonly accountId?: string;
    readonly username?: string;
  },
): string => {
  const stableKey = resolveOptionalStableIdentityKey(state, value);

  if (stableKey !== undefined) {
    return stableKey;
  }

  throw new Error(
    `Unable to resolve Twitter identity for accountId="${value.accountId ?? ''}" username="${value.username ?? ''}".`,
  );
};

const resolveOptionalStableIdentityKey = (
  state: IdentityResolverState,
  value: {
    readonly accountId?: string;
    readonly username?: string;
  },
): string | undefined => {
  if (value.accountId !== undefined) {
    const byAccount = state.stableKeyByAccountId.get(value.accountId);

    if (byAccount !== undefined) {
      return byAccount;
    }
  }

  const normalizedUsername = normalizeOptionalHandle(value.username);

  if (normalizedUsername !== undefined) {
    const placeholderStableKey = resolveAmbiguousUsernamePlaceholderStableKey(
      state,
      normalizedUsername,
    );

    if (placeholderStableKey !== undefined) {
      return placeholderStableKey;
    }

    return state.stableKeyByUsername.get(normalizedUsername);
  }

  return undefined;
};

const resolveAmbiguousUsernamePlaceholderStableKey = (
  state: IdentityResolverState,
  normalizedUsername: string,
): string | undefined => {
  if (!state.ambiguousUsernames.has(normalizedUsername)) {
    return undefined;
  }

  const placeholderStableKey = resolveUsernameStableKey(normalizedUsername);
  const placeholderIdentity = state.byStableKey.get(placeholderStableKey);

  return placeholderIdentity?.accountId === undefined ? placeholderStableKey : undefined;
};

const resolveIdentityDisplayLabel = (
  state: IdentityResolverState,
  stableKey: string,
): string => {
  const identity = state.byStableKey.get(stableKey);

  if (identity === undefined) {
    return stableKey;
  }

  return (
    identity.displayName ??
    (identity.username === undefined ? undefined : `@${identity.username}`) ??
    identity.accountId ??
    stableKey
  );
};

const buildConversationFallbackTitle = (input: {
  readonly participantAccountIds: readonly string[];
  readonly identityState: IdentityResolverState;
}): string => {
  const names = input.participantAccountIds
    .map((accountId) =>
      resolveIdentityDisplayLabel(
        input.identityState,
        resolveStableIdentityKey(input.identityState, {
          accountId,
        }),
      ),
    )
    .slice(0, 4);

  return names.length === 0 ? 'Twitter DM conversation' : names.join(', ');
};

const renderDmStructuralEvent = (input: {
  readonly eventType:
    | 'participantsJoin'
    | 'participantsLeave'
    | 'conversationNameUpdate'
    | 'joinConversation';
  readonly payload: Record<string, unknown>;
  readonly identityState: IdentityResolverState;
}): {
  readonly bodyText: string;
  readonly transcriptVisible: boolean;
  readonly participantStableKeys: readonly string[];
} => {
  if (input.eventType === 'participantsJoin') {
    const initiatingUserId = readOptionalString(input.payload.initiatingUserId);
    const joinedStableKeys = readArray(input.payload.userIds, 'participantsJoin.userIds').map(
      (userId, index) =>
        resolveStableIdentityKey(input.identityState, {
          accountId: readRequiredString(userId, `participantsJoin.userIds[${index}]`),
        }),
    );
    const joinedNames = joinedStableKeys
      .map((stableKey) => resolveIdentityDisplayLabel(input.identityState, stableKey))
      .join(', ');

    return {
      bodyText:
        initiatingUserId === undefined
          ? `${joinedNames} joined the conversation`
          : `${resolveIdentityDisplayLabel(
              input.identityState,
              resolveStableIdentityKey(input.identityState, {
                accountId: initiatingUserId,
              }),
            )} added ${joinedNames}`,
      transcriptVisible: true,
      participantStableKeys: joinedStableKeys,
    };
  }

  if (input.eventType === 'participantsLeave') {
    const leftStableKeys = readArray(input.payload.userIds, 'participantsLeave.userIds').map(
      (userId, index) =>
        resolveStableIdentityKey(input.identityState, {
          accountId: readRequiredString(userId, `participantsLeave.userIds[${index}]`),
        }),
    );

    return {
      bodyText: `${leftStableKeys
        .map((stableKey) => resolveIdentityDisplayLabel(input.identityState, stableKey))
        .join(', ')} left the conversation`,
      transcriptVisible: true,
      participantStableKeys: leftStableKeys,
    };
  }

  if (input.eventType === 'conversationNameUpdate') {
    const initiatingUserId = readOptionalString(input.payload.initiatingUserId);
    const name = readRequiredString(
      input.payload.name,
      'conversationNameUpdate.name',
    );

    return {
      bodyText:
        initiatingUserId === undefined
          ? `Conversation renamed to "${name}"`
          : `${resolveIdentityDisplayLabel(
              input.identityState,
              resolveStableIdentityKey(input.identityState, {
                accountId: initiatingUserId,
              }),
            )} renamed the conversation to "${name}"`,
      transcriptVisible: true,
      participantStableKeys: [],
    };
  }

  const initiatingUserId = readOptionalString(input.payload.initiatingUserId);
  const participantStableKeys = readArray(
    input.payload.participantsSnapshot,
    'joinConversation.participantsSnapshot',
  ).map((userId, index) =>
    resolveStableIdentityKey(input.identityState, {
      accountId: readRequiredString(
        userId,
        `joinConversation.participantsSnapshot[${index}]`,
      ),
    }),
  );

  return {
    bodyText:
      initiatingUserId === undefined
        ? `Conversation started with ${participantStableKeys.length} participants`
        : `${resolveIdentityDisplayLabel(
            input.identityState,
            resolveStableIdentityKey(input.identityState, {
              accountId: initiatingUserId,
            }),
          )} started the conversation`,
    transcriptVisible: true,
    participantStableKeys,
  };
};

const resolveTweetMediaReferences = (
  tweet: ParsedTwitterTweet,
  archiveEntries: readonly string[],
  mediaDirectory: string,
): TwitterRecordDraft['mediaReferences'] => {
  const candidateFileNames = tweet.media.flatMap((media) =>
    [
      media.mediaUrl,
      media.mediaUrlHttps,
      ...media.variantUrls,
    ]
      .filter((value): value is string => value !== undefined)
      .map((value) => basename(value)),
  );

  return resolvePrefixedArchiveEntries({
    prefix: buildMediaEntryPrefix(mediaDirectory, tweet.id),
    archiveEntries,
    preferredFileNames: candidateFileNames,
    roleKey: 'attachment',
    metadata: {
      media_type: 'tweet_media',
    },
  });
};

const resolveDmMediaReferences = (input: {
  readonly recordExternalId: string;
  readonly mediaUrls: readonly string[];
  readonly archiveEntries: readonly string[];
  readonly mediaDirectory: string;
}): TwitterRecordDraft['mediaReferences'] =>
  resolvePrefixedArchiveEntries({
    prefix: buildMediaEntryPrefix(input.mediaDirectory, input.recordExternalId),
    archiveEntries: input.archiveEntries,
    preferredFileNames: input.mediaUrls.map((mediaUrl) => basename(mediaUrl)),
    roleKey: 'attachment',
    metadata: {
      media_type: 'dm_media',
      media_directory: input.mediaDirectory,
    },
  });

const resolvePrefixedArchiveEntries = (input: {
  readonly prefix: string;
  readonly archiveEntries: readonly string[];
  readonly preferredFileNames: readonly string[];
  readonly roleKey: string;
  readonly metadata: Record<string, unknown>;
}): TwitterRecordDraft['mediaReferences'] => {
  const matchingEntries = input.archiveEntries.filter((entry) => entry.startsWith(input.prefix));
  const preferredOrder = input.preferredFileNames.reduce<Map<string, number>>(
    (accumulator, fileName, index) => accumulator.set(fileName, index),
    new Map<string, number>(),
  );

  return matchingEntries
    .slice()
    .sort((left, right) => {
      const leftName = resolveArchiveEntryPreferredFileName(left, input.prefix);
      const rightName = resolveArchiveEntryPreferredFileName(right, input.prefix);
      const leftOrder = preferredOrder.get(leftName);
      const rightOrder = preferredOrder.get(rightName);

      if (leftOrder !== undefined && rightOrder !== undefined && leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
      }

      if (leftOrder !== undefined && rightOrder === undefined) {
        return -1;
      }

      if (leftOrder === undefined && rightOrder !== undefined) {
        return 1;
      }

      return left.localeCompare(right);
    })
    .map((archiveEntryPath, sortOrder) => ({
      archiveEntryPath,
      roleKey: input.roleKey,
      sortOrder,
      metadata: {
        ...input.metadata,
        archive_entry_path: archiveEntryPath,
      },
    }));
};

const resolveArchiveEntryPreferredFileName = (
  archiveEntryPath: string,
  prefix: string,
): string =>
  archiveEntryPath.startsWith(prefix)
    ? archiveEntryPath.slice(prefix.length)
    : basename(archiveEntryPath);

const resolveTwitterArchiveMediaDirectories = (archive: TwitterLoadedArchive): {
  readonly tweets: string;
  readonly directMessages: string;
  readonly directMessagesGroup: string;
} => ({
  tweets: resolveTwitterManifestMediaDirectory(
    archive,
    'tweets',
    DEFAULT_TWEET_MEDIA_DIRECTORY,
  ),
  directMessages: resolveTwitterManifestMediaDirectory(
    archive,
    'directMessages',
    DEFAULT_DIRECT_MESSAGE_MEDIA_DIRECTORY,
  ),
  directMessagesGroup: resolveTwitterManifestMediaDirectory(
    archive,
    'directMessagesGroup',
    DEFAULT_GROUP_DIRECT_MESSAGE_MEDIA_DIRECTORY,
  ),
});

const resolveTwitterManifestMediaDirectory = (
  archive: TwitterLoadedArchive,
  datasetKey: 'tweets' | 'directMessages' | 'directMessagesGroup',
  fallback: string,
): string => {
  const rawDirectory = archive.manifest.dataTypes[datasetKey]?.mediaDirectory?.trim();

  return rawDirectory === undefined || rawDirectory.length === 0
    ? fallback
    : rawDirectory.replace(/\/+$/u, '');
};

const isDmMediaUrlToken = (input: {
  readonly token: string;
  readonly expanded?: string;
  readonly display?: string;
  readonly mediaUrlBasenames: ReadonlySet<string>;
}): boolean => {
  const mediaUrlBasenames = Array.from(input.mediaUrlBasenames);

  return [
    input.token,
    input.expanded,
    input.display,
  ]
    .filter((value): value is string => value !== undefined && value.length > 0)
    .some((value) =>
      mediaUrlBasenames.some((mediaUrlBasename) =>
        value.includes(mediaUrlBasename),
      ),
    ) ||
    [input.expanded, input.display]
      .filter((value): value is string => value !== undefined && value.length > 0)
      .some((value) => value.startsWith('https://twitter.com/messages/media/'));
};

const buildMediaEntryPrefix = (mediaDirectory: string, externalId: string): string =>
  `${mediaDirectory}/${externalId}-`;

const resolveMessageEventConversationExternalId = (input: {
  readonly messageEvent: ParsedTwitterMessageEvent;
  readonly conversationById: ReadonlyMap<string, DmConversationAccumulator>;
  readonly directConversationIdByParticipantSet: ReadonlyMap<string, string>;
}): string => {
  if (input.conversationById.has(input.messageEvent.normalizedConversationId)) {
    return input.messageEvent.normalizedConversationId;
  }

  if (!input.messageEvent.conversationId.includes(':')) {
    return input.messageEvent.normalizedConversationId;
  }

  return (
    input.directConversationIdByParticipantSet.get(
      buildDirectConversationParticipantSetKey(
        normalizeMessageEventConversationId(input.messageEvent.conversationId)
          .split('-')
          .filter((participantId) => participantId.length > 0),
      ),
    ) ?? input.messageEvent.normalizedConversationId
  );
};

const buildDirectConversationParticipantSetKey = (
  participantAccountIds: readonly string[],
): string =>
  participantAccountIds
    .slice()
    .sort(compareNumericStringLike)
    .join('-');

const normalizeTwitterBody = (input: {
  readonly rawText: string;
  readonly urlReplacements: readonly {
    readonly token?: string;
    readonly replacement: string;
  }[];
}): {
  readonly normalizedText: string;
  readonly normalizationSteps: readonly string[];
} => {
  const replaced = input.urlReplacements.reduce<string>((text, replacement) => {
    if (replacement.token === undefined || replacement.token.length === 0) {
      return text;
    }

    return text.split(replacement.token).join(replacement.replacement);
  }, input.rawText);
  const paragraphNormalized = normalizeParagraphWhitespace(replaced);
  const normalized = normalizeText(paragraphNormalized);

  return {
    normalizedText: preserveParagraphBreaks(normalized.rawText),
    normalizationSteps: [
      ...(replaced !== input.rawText ? ['replace_urls'] : []),
      ...(paragraphNormalized !== replaced ? ['normalize_paragraph_whitespace'] : []),
      ...normalized.normalizationSteps.filter((step) => step !== 'collapse_whitespace'),
    ],
  };
};

const normalizeParagraphWhitespace = (value: string): string =>
  value
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const preserveParagraphBreaks = (value: string): string =>
  value
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const buildContentSignature = (input: {
  readonly recordTypeKey: string;
  readonly normalizedBodyText: string;
  readonly mediaReferences: readonly { readonly archiveEntryPath: string }[];
  readonly normalizationVersion: string;
  readonly chunkingVersion?: string;
  readonly tokenCounterKey?: string;
  readonly vectorizationVersion?: string;
  readonly languageCode?: string;
}): string =>
  sha256Hex(
    JSON.stringify({
      record_type_key: input.recordTypeKey,
      normalization_version: input.normalizationVersion,
      normalized_body_sha256: sha256Hex(input.normalizedBodyText),
      media_archive_entry_paths: input.mediaReferences.map(
        (reference) => reference.archiveEntryPath,
      ),
      chunking_version: input.chunkingVersion,
      token_counter_key: input.tokenCounterKey,
      vectorization_version: input.vectorizationVersion,
      language_code: input.languageCode,
    }),
  );

const dedupeParticipants = (
  participants: readonly {
    readonly stableIdentityKey: string;
    readonly roleKey: string;
    readonly metadata?: Record<string, unknown>;
  }[],
): readonly {
  readonly stableIdentityKey: string;
  readonly roleKey: string;
  readonly metadata?: Record<string, unknown>;
}[] =>
  Array.from(
    participants.reduce<Map<string, typeof participants[number]>>((accumulator, participant) => {
      const key = `${participant.stableIdentityKey}:${participant.roleKey}`;

      if (!accumulator.has(key)) {
        accumulator.set(key, participant);
      }

      return accumulator;
    }, new Map<string, typeof participants[number]>()),
  ).map(([, participant]) => participant);

const buildRecordTitle = (
  bodyText: string,
  fallbackPrefix: string,
): string => {
  const firstLine = bodyText
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.length > 0);

  if (firstLine === undefined) {
    return fallbackPrefix;
  }

  const codePoints = Array.from(firstLine);

  return codePoints.length <= 80
    ? firstLine
    : `${codePoints.slice(0, 77).join('')}...`;
};

const buildTemporalSourceOrderKey = (
  occurredAt: Date,
  stableId: string,
): string =>
  `${String(occurredAt.getTime()).padStart(16, '0')}:${stableId}`;

const buildArchiveOrderKey = (
  partIndex: number,
  rowIndex: number,
): string =>
  `part:${String(partIndex).padStart(8, '0')}:row:${String(rowIndex).padStart(8, '0')}`;

const normalizeOptionalHandle = (
  value: string | undefined,
): string | undefined =>
  value === undefined ? undefined : value.replace(/^@/u, '').trim().toLowerCase();

const buildUsernameProfileUrl = (username: string): string =>
  `https://twitter.com/${username.replace(/^@/u, '')}`;

const stripHtmlAnchorText = (value: string | undefined): string | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const match = value.match(/>([^<]+)</u);
  return match === null ? value : match[1].trim();
};

const collectUnsupportedMessageEventWarnings = (
  messageEvents: readonly ParsedTwitterMessageEvent[],
): readonly string[] =>
  messageEvents
    .flatMap((messageEvent) => {
      const detailKeys = Object.keys(messageEvent.detail);

      return detailKeys.length === 0 ? [] : [detailKeys[0]];
    })
    .filter((detailKey) => detailKey !== 'markConversationReadEvent')
    .map((detailKey) => `messageEvent:unsupported_detail:${detailKey}`);

const sha256Hex = (value: string): string =>
  createHash('sha256').update(value).digest('hex');

const toMetadataValueArray = (value: unknown): readonly unknown[] => {
  if (value === undefined) {
    return [];
  }

  return Array.isArray(value) ? value : [value];
};
