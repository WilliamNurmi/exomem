import { strict as assert } from 'node:assert';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  discoverTwitterArchive,
  loadTwitterArchive,
} from '../ingestion/twitter/archive';
import { TwitterLoadedArchive } from '../ingestion/twitter/types';
import {
  transformTwitterArchive,
} from '../ingestion/twitter/transform';
import {
  normalizeMessageEventConversationId,
} from '../ingestion/twitter/validation';
import {
  parseTharConfigFile,
  parseYtdArrayAssignment,
} from '../ingestion/twitter/ytd';
import {
  createTwitterFixtureArchive,
  TWITTER_FIXTURE,
} from './fixtures/twitter/archive-fixture';

void test('parseTharConfigFile parses manifest wrapper and parseYtdArrayAssignment parses dataset wrapper', () => {
  const manifest = parseTharConfigFile(
    'window.__THAR_CONFIG = {"userInfo":{"accountId":"1","userName":"user","displayName":"User"},"archiveInfo":{"sizeBytes":"1","generationDate":"2026-01-01T00:00:00.000Z","isPartialArchive":false,"maxPartSizeBytes":"10"},"dataTypes":{"tweets":{"files":[{"fileName":"data/tweets.js","globalName":"YTD.tweets.part0","count":"1"}]}}};',
    'data/manifest.js',
  );
  const datasetPart = parseYtdArrayAssignment(
    'window.YTD.tweets.part0 = [{"tweet":{"id_str":"1"}}];',
    'data/tweets.js',
    'tweets',
  );

  assert.equal(manifest.userInfo.accountId, '1');
  assert.equal(datasetPart.partIndex, 0);
  assert.equal(datasetPart.rows.length, 1);
});

void test('normalizeMessageEventConversationId normalizes direct and group sidecar ids', () => {
  assert.equal(normalizeMessageEventConversationId('2000:1000'), '2000-1000');
  assert.equal(normalizeMessageEventConversationId('g9000'), '9000');
});

void test('transformTwitterArchive merges identity evidence and resolves media paths', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'exomem-twitter-archive-'));

  try {
    const fixture = await createTwitterFixtureArchive({
      temporaryDirectory,
    });
    const archive = await discoverTwitterArchive(
      fixture.sourceDirectoryPath,
      fixture.archivePath,
    );
    const loadedArchive = await loadTwitterArchive(archive);
    const bundle = transformTwitterArchive(loadedArchive);
    const buddyIdentity = bundle.identities.find(
      (identity) => identity.accountId === TWITTER_FIXTURE.buddyAccountId,
    );
    const phantomGroupIdentity = bundle.identities.find(
      (identity) =>
        identity.accountId === TWITTER_FIXTURE.groupConversationId ||
        identity.externalId === TWITTER_FIXTURE.groupConversationId,
    );
    const tweetRecord = bundle.records.find(
      (record) => record.recordTypeKey === 'twitter_tweet',
    );
    const directMessageRecord = bundle.records.find(
      (record) => record.externalId === TWITTER_FIXTURE.directMessageWithMediaId,
    );
    const groupCollection = bundle.collections.find(
      (collection) => collection.externalId === TWITTER_FIXTURE.groupConversationId,
    );
    const sidecarEvent = bundle.records.find(
      (record) => record.externalId === 'message_event:sidecar-1',
    );

    if (
      buddyIdentity === undefined ||
      tweetRecord === undefined ||
      directMessageRecord === undefined ||
      groupCollection === undefined ||
      sidecarEvent === undefined
    ) {
      throw new Error('Expected Twitter fixture entities were not produced.');
    }

    assert.equal(bundle.warnings.length, 0);
    assert.equal(buddyIdentity.username, TWITTER_FIXTURE.buddyUsername);
    assert.equal(buddyIdentity.accountId, TWITTER_FIXTURE.buddyAccountId);
    assert.equal(phantomGroupIdentity, undefined);
    assert.equal(tweetRecord.rawItem?.sourcePath, 'data/tweets.js#row:0');
    assert.deepEqual(
      tweetRecord.mediaReferences.map((reference) => reference.archiveEntryPath),
      [`data/tweets_media/${TWITTER_FIXTURE.tweetWithMediaId}-tweet-photo.jpg`],
    );
    assert.deepEqual(
      directMessageRecord.mediaReferences.map((reference) => reference.archiveEntryPath),
      [
        `data/direct_messages_media/${TWITTER_FIXTURE.directMessageWithMediaId}-direct-photo.jpg`,
      ],
    );
    assert.equal(groupCollection.participantStableKeys.length, 4);
    assert.equal(sidecarEvent.collectionExternalId, TWITTER_FIXTURE.directConversationId);
    assert.equal(
      bundle.rawItems.some((rawItem) => rawItem.rawTypeKey === 'twitter_account'),
      true,
    );
    assert.equal(
      bundle.rawItems.some((rawItem) => rawItem.rawTypeKey === 'twitter_profile'),
      true,
    );
  } finally {
    await rm(temporaryDirectory, {
      recursive: true,
      force: true,
    });
  }
});

void test('transformTwitterArchive matches DM sidecars to the archive conversation ordering', () => {
  const bundle = transformTwitterArchive(
    createLoadedArchiveWithTweets([], {
      directMessagesRows: [
        {
          dmConversation: {
            conversationId: '1000-2000',
            messages: [
              {
                messageCreate: {
                  recipientId: '2000',
                  senderId: '1000',
                  id: 'dm-1',
                  createdAt: '2026-01-01T00:00:00.000Z',
                  text: 'Hello from the direct thread',
                  urls: [],
                  mediaUrls: [],
                  reactions: [],
                  editHistory: [],
                },
              },
            ],
          },
        },
      ],
      messageEventRows: [
        {
          messageEvent: {
            senderId: '1000',
            conversationId: '2000:1000',
            messageId: 'sidecar-ordered',
            createdAtMsec: '1767225600000',
            detail: {
              markConversationReadEvent: {
                seenUntilSequenceId: 'dm-1',
              },
            },
          },
        },
      ],
    }),
  );
  const sidecarEvent = bundle.records.find(
    (record) => record.externalId === 'message_event:sidecar-ordered',
  );

  if (sidecarEvent === undefined) {
    throw new Error('Expected DM sidecar event was not produced.');
  }

  assert.equal(sidecarEvent.collectionExternalId, '1000-2000');
  assert.equal(sidecarEvent.recordMetadata.conversation_known, true);
});

void test('transformTwitterArchive indexes conversation participants on resolved DM sidecar events', () => {
  const bundle = transformTwitterArchive(
    createLoadedArchiveWithTweets([], {
      directMessagesRows: [
        {
          dmConversation: {
            conversationId: '1000-2000',
            messages: [
              {
                messageCreate: {
                  recipientId: '2000',
                  senderId: '1000',
                  id: 'dm-sidecar-participants',
                  createdAt: '2026-01-01T00:00:00.000Z',
                  text: 'Conversation exists for sidecar resolution',
                  urls: [],
                  mediaUrls: [],
                  reactions: [],
                  editHistory: [],
                },
              },
            ],
          },
        },
      ],
      messageEventRows: [
        {
          messageEvent: {
            senderId: '1000',
            conversationId: '2000:1000',
            messageId: 'sidecar-participants',
            createdAtMsec: '1767225600000',
            detail: {
              markConversationReadEvent: {
                seenUntilSequenceId: 'dm-sidecar-participants',
              },
            },
          },
        },
      ],
    }),
  );
  const sidecarEvent = bundle.records.find(
    (record) => record.externalId === 'message_event:sidecar-participants',
  );

  if (sidecarEvent === undefined) {
    throw new Error('Expected DM sidecar event was not produced.');
  }

  assert.deepEqual(
    sidecarEvent.participants.map((participant) => ({
      stableIdentityKey: participant.stableIdentityKey,
      roleKey: participant.roleKey,
    })),
    [
      {
        stableIdentityKey: 'account:primary_user',
        roleKey: 'author',
      },
      {
        stableIdentityKey: 'account:2000',
        roleKey: 'participant',
      },
    ],
  );
});

void test('transformTwitterArchive normalizes DM attachment urls as media markers', () => {
  const bundle = transformTwitterArchive(
    createLoadedArchiveWithTweets([], {
      entries: [
        'data/account.js',
        'data/profile.js',
        'data/tweets.js',
        'data/direct-messages.js',
        'data/direct_messages_media/dm-media-only-direct-photo.jpg',
      ],
      directMessagesRows: [
        {
          dmConversation: {
            conversationId: '1000-2000',
            messages: [
              {
                messageCreate: {
                  recipientId: '2000',
                  senderId: '1000',
                  id: 'dm-media-only',
                  createdAt: '2026-01-01T00:00:00.000Z',
                  text: 'Photo attached https://t.co/dmMedia',
                  urls: [
                    {
                      url: 'https://t.co/dmMedia',
                      expanded: 'https://twitter.com/messages/media/5001',
                      display: 'pic.twitter.com/direct-photo.jpg',
                    },
                  ],
                  mediaUrls: [
                    'https://ton.twitter.com/dm/direct-photo.jpg',
                  ],
                  reactions: [],
                  editHistory: [],
                },
              },
            ],
          },
        },
      ],
    }),
  );
  const directMessageRecord = bundle.records.find(
    (record) => record.externalId === 'dm-media-only',
  );

  if (directMessageRecord === undefined) {
    throw new Error('Expected DM media record was not produced.');
  }

  assert.equal(directMessageRecord.version.bodyText, 'Photo attached [media]');
  assert.equal(
    directMessageRecord.version.bodyText.includes('https://twitter.com/messages/media/5001'),
    false,
  );
});

void test('transformTwitterArchive indexes non-author DM participants on message records', () => {
  const bundle = transformTwitterArchive(
    createLoadedArchiveWithTweets([], {
      directMessagesRows: [
        {
          dmConversation: {
            conversationId: '1000-2000',
            messages: [
              {
                messageCreate: {
                  recipientId: '2000',
                  senderId: '1000',
                  id: 'dm-participants',
                  createdAt: '2026-01-01T00:00:00.000Z',
                  text: 'Checking participant indexing',
                  urls: [],
                  mediaUrls: [],
                  reactions: [],
                  editHistory: [],
                },
              },
            ],
          },
        },
      ],
    }),
  );
  const directMessageRecord = bundle.records.find(
    (record) => record.externalId === 'dm-participants',
  );

  if (directMessageRecord === undefined) {
    throw new Error('Expected DM participant record was not produced.');
  }

  assert.deepEqual(
    directMessageRecord.participants.map((participant) => ({
      stableIdentityKey: participant.stableIdentityKey,
      roleKey: participant.roleKey,
    })),
    [
      {
        stableIdentityKey: 'account:primary_user',
        roleKey: 'author',
      },
      {
        stableIdentityKey: 'account:2000',
        roleKey: 'participant',
      },
    ],
  );
});

void test('transformTwitterArchive scopes group DM message participants to the event timeline', () => {
  const bundle = transformTwitterArchive(
    createLoadedArchiveWithTweets([], {
      directMessagesGroupRows: [
        {
          dmConversation: {
            conversationId: '9000',
            messages: [
              {
                joinConversation: {
                  initiatingUserId: '1000',
                  participantsSnapshot: ['1000', '2000'],
                  createdAt: '2026-01-01T00:00:00.000Z',
                },
              },
              {
                messageCreate: {
                  senderId: '2000',
                  id: 'group-before-join',
                  createdAt: '2026-01-01T00:01:00.000Z',
                  text: 'Before the new member arrives',
                  urls: [],
                  mediaUrls: [],
                  reactions: [],
                  editHistory: [],
                },
              },
              {
                participantsJoin: {
                  initiatingUserId: '1000',
                  userIds: ['3000'],
                  createdAt: '2026-01-01T00:02:00.000Z',
                },
              },
              {
                messageCreate: {
                  senderId: '3000',
                  id: 'group-after-join',
                  createdAt: '2026-01-01T00:03:00.000Z',
                  text: 'I just joined',
                  urls: [],
                  mediaUrls: [],
                  reactions: [],
                  editHistory: [],
                },
              },
              {
                participantsLeave: {
                  userIds: ['2000'],
                  createdAt: '2026-01-01T00:04:00.000Z',
                },
              },
              {
                messageCreate: {
                  senderId: '1000',
                  id: 'group-after-leave',
                  createdAt: '2026-01-01T00:05:00.000Z',
                  text: 'Back to the smaller group',
                  urls: [],
                  mediaUrls: [],
                  reactions: [],
                  editHistory: [],
                },
              },
            ],
          },
        },
      ],
    }),
  );
  const beforeJoin = bundle.records.find(
    (record) => record.externalId === 'group-before-join',
  );
  const afterJoin = bundle.records.find(
    (record) => record.externalId === 'group-after-join',
  );
  const afterLeave = bundle.records.find(
    (record) => record.externalId === 'group-after-leave',
  );

  if (beforeJoin === undefined || afterJoin === undefined || afterLeave === undefined) {
    throw new Error('Expected group DM message records were not produced.');
  }

  assert.deepEqual(
    beforeJoin.participants.map((participant) => ({
      stableIdentityKey: participant.stableIdentityKey,
      roleKey: participant.roleKey,
    })),
    [
      {
        stableIdentityKey: 'account:2000',
        roleKey: 'author',
      },
      {
        stableIdentityKey: 'account:primary_user',
        roleKey: 'participant',
      },
    ],
  );
  assert.deepEqual(
    afterJoin.participants.map((participant) => ({
      stableIdentityKey: participant.stableIdentityKey,
      roleKey: participant.roleKey,
    })),
    [
      {
        stableIdentityKey: 'account:3000',
        roleKey: 'author',
      },
      {
        stableIdentityKey: 'account:primary_user',
        roleKey: 'participant',
      },
      {
        stableIdentityKey: 'account:2000',
        roleKey: 'participant',
      },
    ],
  );
  assert.deepEqual(
    afterLeave.participants.map((participant) => ({
      stableIdentityKey: participant.stableIdentityKey,
      roleKey: participant.roleKey,
    })),
    [
      {
        stableIdentityKey: 'account:primary_user',
        roleKey: 'author',
      },
      {
        stableIdentityKey: 'account:3000',
        roleKey: 'participant',
      },
    ],
  );
});

void test('transformTwitterArchive preserves media-only DMs when local media files are missing', () => {
  const bundle = transformTwitterArchive(
    createLoadedArchiveWithTweets([], {
      directMessagesRows: [
        {
          dmConversation: {
            conversationId: '1000-2000',
            messages: [
              {
                messageCreate: {
                  recipientId: '2000',
                  senderId: '1000',
                  id: 'dm-missing-media-file',
                  createdAt: '2026-01-01T00:00:00.000Z',
                  text: '',
                  urls: [],
                  mediaUrls: ['https://ton.twitter.com/dm/missing-photo.jpg'],
                  reactions: [],
                  editHistory: [],
                },
              },
            ],
          },
        },
      ],
    }),
  );
  const directMessageRecord = bundle.records.find(
    (record) => record.externalId === 'dm-missing-media-file',
  );

  if (directMessageRecord === undefined) {
    throw new Error('Expected DM media-only record was not produced.');
  }

  assert.equal(directMessageRecord.version.bodyText, '[media x1]');
  assert.equal(directMessageRecord.modality, 'MIXED');
  assert.equal(directMessageRecord.mediaReferences.length, 0);
  assert.equal(directMessageRecord.recordMetadata.media_count, 1);
  assert.equal(directMessageRecord.recordMetadata.resolved_media_count, 0);
});

void test('transformTwitterArchive classifies tweet payload media even when local files are missing', () => {
  const bundle = transformTwitterArchive(
    createLoadedArchiveWithTweets([
      {
        tweet: {
          id_str: 'tweet-missing-media-file',
          created_at: '2026-01-01T00:00:00.000Z',
          full_text: 'Missing local media https://t.co/missingMedia',
          entities: {
            urls: [],
            media: [
              {
                id_str: 'media-missing',
                url: 'https://t.co/missingMedia',
                media_url: 'https://pbs.twimg.com/media/missing-media.jpg',
                media_url_https: 'https://pbs.twimg.com/media/missing-media.jpg',
                type: 'photo',
              },
            ],
          },
        },
      },
    ]),
  );
  const tweetRecord = bundle.records.find(
    (record) => record.externalId === 'tweet-missing-media-file',
  );

  if (tweetRecord === undefined) {
    throw new Error('Expected tweet with missing media file was not produced.');
  }

  assert.equal(tweetRecord.version.bodyText, 'Missing local media [media]');
  assert.equal(tweetRecord.modality, 'MIXED');
  assert.equal(tweetRecord.recordMetadata.has_media, true);
  assert.equal(tweetRecord.recordMetadata.media_count, 1);
  assert.equal(tweetRecord.recordMetadata.resolved_media_count, 0);
  assert.equal(tweetRecord.version.metadata.media_count, 1);
  assert.equal(tweetRecord.version.metadata.resolved_media_count, 0);
  assert.equal(tweetRecord.mediaReferences.length, 0);
});

void test('transformTwitterArchive preserves multipart like ordering from YTD part indexes', () => {
  const bundle = transformTwitterArchive(
    createLoadedArchiveWithTweets([], {
      likeParts: [
        {
          partIndex: 1,
          archiveEntryPath: 'data/like-part1.js',
          rows: [
            {
              like: {
                tweetId: 'like-from-part-1',
                fullText: 'Like from part 1',
              },
            },
          ],
        },
        {
          partIndex: 0,
          archiveEntryPath: 'data/like.js',
          rows: [
            {
              like: {
                tweetId: 'like-from-part-0',
                fullText: 'Like from part 0',
              },
            },
          ],
        },
      ],
    }),
  );
  const partZeroLike = bundle.records.find(
    (record) => record.externalId === 'like-from-part-0',
  );
  const partOneLike = bundle.records.find(
    (record) => record.externalId === 'like-from-part-1',
  );

  if (partZeroLike === undefined || partOneLike === undefined) {
    throw new Error('Expected multipart like records were not produced.');
  }

  assert.equal(partZeroLike.sourceOrderKey, 'part:00000000:row:00000000');
  assert.equal(partOneLike.sourceOrderKey, 'part:00000001:row:00000000');
});

void test('transformTwitterArchive keeps recycled usernames on separate account identities', () => {
  const bundle = transformTwitterArchive(
    createLoadedArchiveWithTweets([
      {
        tweet: {
          id_str: 'tweet-1',
          created_at: '2026-01-01T00:00:00.000Z',
          full_text: 'Hello @recycled_handle',
          entities: {
            user_mentions: [
              {
                id_str: '2000',
                screen_name: 'recycled_handle',
                name: 'First Account',
              },
            ],
            urls: [],
          },
        },
      },
      {
        tweet: {
          id_str: 'tweet-2',
          created_at: '2026-01-02T00:00:00.000Z',
          full_text: 'Hello again @recycled_handle',
          entities: {
            user_mentions: [
              {
                id_str: '3000',
                screen_name: 'recycled_handle',
                name: 'Second Account',
              },
            ],
            urls: [],
          },
        },
      },
    ]),
  );

  const recycledIdentities = bundle.identities
    .filter((identity) => identity.username === 'recycled_handle')
    .map((identity) => identity.accountId)
    .sort();

  assert.deepEqual(recycledIdentities, ['2000', '3000']);
});

void test('transformTwitterArchive leaves ambiguous username-only references unresolved', () => {
  const bundle = transformTwitterArchive(
    createLoadedArchiveWithTweets(
      [
        {
          tweet: {
            id_str: 'tweet-placeholder',
            created_at: '2026-01-01T00:00:00.000Z',
            full_text: 'Hello @recycled_handle',
            entities: {
              user_mentions: [
                {
                  screen_name: 'recycled_handle',
                  name: 'Unknown Account',
                },
              ],
              urls: [],
            },
          },
        },
        {
          tweet: {
            id_str: 'tweet-first-account',
            created_at: '2026-01-02T00:00:00.000Z',
            full_text: 'Hello again @recycled_handle',
            entities: {
              user_mentions: [
                {
                  id_str: '2000',
                  screen_name: 'recycled_handle',
                  name: 'First Account',
                },
              ],
              urls: [],
            },
          },
        },
        {
          tweet: {
            id_str: 'tweet-second-account',
            created_at: '2026-01-03T00:00:00.000Z',
            full_text: 'Welcome back @recycled_handle',
            entities: {
              user_mentions: [
                {
                  id_str: '3000',
                  screen_name: 'recycled_handle',
                  name: 'Second Account',
                },
              ],
              urls: [],
            },
          },
        },
        {
          tweet: {
            id_str: 'tweet-reply-target',
            created_at: '2026-01-04T00:00:00.000Z',
            full_text: 'Replying without an account id',
            in_reply_to_screen_name: 'recycled_handle',
            entities: {
              user_mentions: [],
              urls: [],
            },
          },
        },
      ],
      {
        noteTweetRows: [
          {
            noteTweet: {
              noteTweetId: 'note-ambiguous-mention',
              createdAt: '2026-01-05T00:00:00.000Z',
              core: {
                text: 'Ping @recycled_handle',
                mentions: [
                  {
                    screenName: 'recycled_handle',
                  },
                ],
                urls: [],
              },
            },
          },
        ],
      },
    ),
  );
  const replyTargetTweet = bundle.records.find(
    (record) => record.externalId === 'tweet-reply-target',
  );
  const ambiguousNoteTweet = bundle.records.find(
    (record) => record.externalId === 'note-ambiguous-mention',
  );

  if (replyTargetTweet === undefined || ambiguousNoteTweet === undefined) {
    throw new Error('Expected ambiguous-reference records were not produced.');
  }

  assert.equal(
    replyTargetTweet.participants.some(
      (participant) => participant.roleKey === 'reply_target',
    ),
    false,
  );
  assert.equal(
    ambiguousNoteTweet.participants.some(
      (participant) => participant.roleKey === 'mentioned',
    ),
    false,
  );
});

void test('transformTwitterArchive preserves payload attachment order for prefixed media entries', () => {
  const bundle = transformTwitterArchive(
    createLoadedArchiveWithTweets(
      [
        {
          tweet: {
            id_str: 'tweet-media-order',
            created_at: '2026-01-01T00:00:00.000Z',
            full_text: 'Two photos https://t.co/right https://t.co/left',
            entities: {
              urls: [],
              media: [
                {
                  id_str: 'media-right',
                  url: 'https://t.co/right',
                  media_url: 'https://pbs.twimg.com/media/right.jpg',
                  media_url_https: 'https://pbs.twimg.com/media/right.jpg',
                  type: 'photo',
                },
                {
                  id_str: 'media-left',
                  url: 'https://t.co/left',
                  media_url: 'https://pbs.twimg.com/media/left.jpg',
                  media_url_https: 'https://pbs.twimg.com/media/left.jpg',
                  type: 'photo',
                },
              ],
            },
          },
        },
      ],
      {
        entries: [
          'data/account.js',
          'data/profile.js',
          'data/tweets.js',
          'data/tweets_media/tweet-media-order-z-left.jpg',
          'data/tweets_media/tweet-media-order-a-right.jpg',
        ],
      },
    ),
  );
  const mediaTweet = bundle.records.find(
    (record) => record.externalId === 'tweet-media-order',
  );

  if (mediaTweet === undefined) {
    throw new Error('Expected media-order tweet record was not produced.');
  }

  assert.deepEqual(
    mediaTweet.mediaReferences.map((reference) => reference.archiveEntryPath),
    [
      'data/tweets_media/tweet-media-order-a-right.jpg',
      'data/tweets_media/tweet-media-order-z-left.jpg',
    ],
  );
  assert.deepEqual(
    mediaTweet.mediaReferences.map((reference) => reference.sortOrder),
    [0, 1],
  );
});

void test('transformTwitterArchive resolves attachment directories from manifest metadata', () => {
  const bundle = transformTwitterArchive(
    createLoadedArchiveWithTweets(
      [
        {
          tweet: {
            id_str: 'tweet-manifest-media',
            created_at: '2026-01-01T00:00:00.000Z',
            full_text: 'Manifest media https://t.co/customTweetMedia',
            entities: {
              urls: [],
              media: [
                {
                  id_str: 'media-custom-tweet',
                  url: 'https://t.co/customTweetMedia',
                  media_url: 'https://pbs.twimg.com/media/custom-tweet-photo.jpg',
                  media_url_https: 'https://pbs.twimg.com/media/custom-tweet-photo.jpg',
                  type: 'photo',
                },
              ],
            },
          },
        },
      ],
      {
        entries: [
          'data/account.js',
          'data/profile.js',
          'data/tweets.js',
          'data/direct-messages.js',
          'data/custom_tweet_media/tweet-manifest-media-custom-tweet-photo.jpg',
          'data/custom_dm_media/dm-manifest-media-custom-dm-photo.jpg',
        ],
        manifestDataTypes: {
          tweets: {
            files: [],
            mediaDirectory: 'data/custom_tweet_media',
          },
          directMessages: {
            files: [],
            mediaDirectory: 'data/custom_dm_media',
          },
        },
        directMessagesRows: [
          {
            dmConversation: {
              conversationId: '1000-2000',
              messages: [
                {
                  messageCreate: {
                    recipientId: '2000',
                    senderId: '1000',
                    id: 'dm-manifest-media',
                    createdAt: '2026-01-02T00:00:00.000Z',
                    text: 'DM with custom media directory',
                    urls: [],
                    mediaUrls: [
                      'https://ton.twitter.com/dm/custom-dm-photo.jpg',
                    ],
                    reactions: [],
                    editHistory: [],
                  },
                },
              ],
            },
          },
        ],
      },
    ),
  );
  const tweetRecord = bundle.records.find(
    (record) => record.externalId === 'tweet-manifest-media',
  );
  const directMessageRecord = bundle.records.find(
    (record) => record.externalId === 'dm-manifest-media',
  );

  if (tweetRecord === undefined || directMessageRecord === undefined) {
    throw new Error('Expected manifest-media records were not produced.');
  }

  assert.deepEqual(
    tweetRecord.mediaReferences.map((reference) => reference.archiveEntryPath),
    ['data/custom_tweet_media/tweet-manifest-media-custom-tweet-photo.jpg'],
  );
  assert.deepEqual(
    directMessageRecord.mediaReferences.map((reference) => reference.archiveEntryPath),
    ['data/custom_dm_media/dm-manifest-media-custom-dm-photo.jpg'],
  );
});

void test('transformTwitterArchive keeps account and profile raw provenance as separate rows', () => {
  const bundle = transformTwitterArchive(createLoadedArchiveWithTweets([]));
  const accountRawItem = bundle.rawItems.find(
    (rawItem) => rawItem.rawTypeKey === 'twitter_account',
  );
  const profileRawItem = bundle.rawItems.find(
    (rawItem) => rawItem.rawTypeKey === 'twitter_profile',
  );

  if (accountRawItem === undefined || profileRawItem === undefined) {
    throw new Error('Expected account/profile raw rows were not produced.');
  }

  assert.equal(accountRawItem.sourcePath, 'data/account.js#row:0');
  assert.deepEqual(
    Object.keys(accountRawItem.payloadJson as Record<string, unknown>),
    ['account'],
  );
  assert.equal(profileRawItem.sourcePath, 'data/profile.js#row:0');
  assert.deepEqual(
    Object.keys(profileRawItem.payloadJson as Record<string, unknown>),
    ['profile'],
  );
});

const createLoadedArchiveWithTweets = (
  tweetRows: readonly unknown[],
  options?: {
    readonly entries?: readonly string[];
    readonly manifestDataTypes?: TwitterLoadedArchive['manifest']['dataTypes'];
    readonly noteTweetRows?: readonly unknown[];
    readonly likeParts?: readonly {
      readonly partIndex: number;
      readonly archiveEntryPath: string;
      readonly rows: readonly unknown[];
    }[];
    readonly directMessagesRows?: readonly unknown[];
    readonly directMessagesGroupRows?: readonly unknown[];
    readonly messageEventRows?: readonly unknown[];
  },
): TwitterLoadedArchive => ({
  archivePath: 'fixture-twitter.zip',
  entries: options?.entries ?? ['data/account.js', 'data/profile.js', 'data/tweets.js'],
  manifest: {
    userInfo: {
      accountId: '1000',
      userName: 'primary_user',
      displayName: 'Primary User',
    },
    archiveInfo: {
      sizeBytes: '0',
      generationDate: '2026-03-20T00:00:00.000Z',
      isPartialArchive: false,
      maxPartSizeBytes: '0',
    },
    dataTypes: options?.manifestDataTypes ?? {},
  },
  datasets: {
    account: [
      {
        datasetKey: 'account',
        partIndex: 0,
        archiveEntryPath: 'data/account.js',
        rows: [
          {
            account: {
              email: 'primary@example.com',
              createdVia: 'web',
              username: 'primary_user',
              accountId: '1000',
              createdAt: '2026-01-01T00:00:00.000Z',
              accountDisplayName: 'Primary User',
            },
          },
        ],
      },
    ],
    profile: [
      {
        datasetKey: 'profile',
        partIndex: 0,
        archiveEntryPath: 'data/profile.js',
        rows: [
          {
            profile: {
              description: {
                bio: '',
                website: '',
                location: '',
              },
            },
          },
        ],
      },
    ],
    tweets: [
      {
        datasetKey: 'tweets',
        partIndex: 0,
        archiveEntryPath: 'data/tweets.js',
        rows: tweetRows,
      },
    ],
    noteTweet:
      options?.noteTweetRows === undefined
        ? []
        : [
            {
              datasetKey: 'noteTweet',
              partIndex: 0,
              archiveEntryPath: 'data/note-tweet.js',
              rows: options.noteTweetRows,
            },
          ],
    like:
      options?.likeParts === undefined
        ? []
        : options.likeParts.map((likePart) => ({
            datasetKey: 'like',
            partIndex: likePart.partIndex,
            archiveEntryPath: likePart.archiveEntryPath,
            rows: likePart.rows,
          })),
    directMessages:
      options?.directMessagesRows === undefined
        ? []
        : [
            {
              datasetKey: 'directMessages',
              partIndex: 0,
              archiveEntryPath: 'data/direct-messages.js',
              rows: options.directMessagesRows,
            },
          ],
    directMessagesGroup:
      options?.directMessagesGroupRows === undefined
        ? []
        : [
            {
              datasetKey: 'directMessagesGroup',
              partIndex: 0,
              archiveEntryPath: 'data/direct-messages-group.js',
              rows: options.directMessagesGroupRows,
            },
          ],
    messageEvent:
      options?.messageEventRows === undefined
        ? []
        : [
            {
              datasetKey: 'messageEvent',
              partIndex: 0,
              archiveEntryPath: 'data/message-event.js',
              rows: options.messageEventRows,
            },
          ],
    follower: [],
    following: [],
    block: [],
    mute: [],
    screenNameChange: [],
    verified: [],
    phoneNumber: [],
    emailAddressChange: [],
  },
});
