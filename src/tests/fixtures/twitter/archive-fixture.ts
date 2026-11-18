import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const executeFile = promisify(execFile);

interface FixtureDatasetFile {
  readonly datasetKey:
    | 'account'
    | 'profile'
    | 'tweets'
    | 'noteTweet'
    | 'like'
    | 'directMessages'
    | 'directMessagesGroup'
    | 'messageEvent'
    | 'follower'
    | 'following'
    | 'block'
    | 'mute'
    | 'screenNameChange'
    | 'verified'
    | 'phoneNumber'
    | 'emailAddressChange';
  readonly fileName: string;
  readonly globalName: string;
  readonly mediaDirectory?: string;
}

export const TWITTER_FIXTURE = {
  primaryAccountId: '1000',
  primaryUsername: 'primary_user',
  buddyAccountId: '2000',
  buddyUsername: 'buddy_2000',
  groupMemberAccountId: '3000',
  newGroupMemberAccountId: '4000',
  tweetWithMediaId: '2001',
  replyTweetId: '2002',
  noteTweetId: '3001',
  likeTweetId: '4001',
  directMessageWithMediaId: '5001',
  directMessageReplyId: '5002',
  groupMessageId: '6001',
  groupConversationId: '9000',
  directConversationId: '1000-2000',
} as const;

const REQUIRED_DATASET_FILES: readonly FixtureDatasetFile[] = [
  {
    datasetKey: 'account',
    fileName: 'data/account.js',
    globalName: 'YTD.account.part0',
  },
  {
    datasetKey: 'profile',
    fileName: 'data/profile.js',
    globalName: 'YTD.profile.part0',
  },
  {
    datasetKey: 'tweets',
    fileName: 'data/tweets.js',
    globalName: 'YTD.tweets.part0',
    mediaDirectory: 'data/tweets_media',
  },
  {
    datasetKey: 'noteTweet',
    fileName: 'data/note-tweet.js',
    globalName: 'YTD.note_tweet.part0',
  },
  {
    datasetKey: 'like',
    fileName: 'data/like.js',
    globalName: 'YTD.like.part0',
  },
  {
    datasetKey: 'directMessages',
    fileName: 'data/direct-messages.js',
    globalName: 'YTD.direct_messages.part0',
    mediaDirectory: 'data/direct_messages_media',
  },
  {
    datasetKey: 'directMessagesGroup',
    fileName: 'data/direct-messages-group.js',
    globalName: 'YTD.direct_messages_group.part0',
    mediaDirectory: 'data/direct_messages_group_media',
  },
  {
    datasetKey: 'messageEvent',
    fileName: 'data/message-event.js',
    globalName: 'YTD.message_event.part0',
  },
  {
    datasetKey: 'follower',
    fileName: 'data/follower.js',
    globalName: 'YTD.follower.part0',
  },
  {
    datasetKey: 'following',
    fileName: 'data/following.js',
    globalName: 'YTD.following.part0',
  },
  {
    datasetKey: 'block',
    fileName: 'data/block.js',
    globalName: 'YTD.block.part0',
  },
  {
    datasetKey: 'mute',
    fileName: 'data/mute.js',
    globalName: 'YTD.mute.part0',
  },
  {
    datasetKey: 'screenNameChange',
    fileName: 'data/screen-name-change.js',
    globalName: 'YTD.screen_name_change.part0',
  },
  {
    datasetKey: 'verified',
    fileName: 'data/verified.js',
    globalName: 'YTD.verified.part0',
  },
  {
    datasetKey: 'phoneNumber',
    fileName: 'data/phone-number.js',
    globalName: 'YTD.phone_number.part0',
  },
  {
    datasetKey: 'emailAddressChange',
    fileName: 'data/email-address-change.js',
    globalName: 'YTD.email_address_change.part0',
  },
] as const;

export const createTwitterFixtureArchive = async (input: {
  readonly temporaryDirectory: string;
}): Promise<{
  readonly archivePath: string;
  readonly sourceDirectoryPath: string;
}> => {
  const sourceDirectoryPath = join(input.temporaryDirectory, 'twitter-source');
  const stagingDirectory = join(input.temporaryDirectory, 'twitter-staging');
  const archivePath = join(sourceDirectoryPath, 'twitter_fixture.zip');

  await mkdir(sourceDirectoryPath, { recursive: true });
  await mkdir(stagingDirectory, { recursive: true });

  await writeFixtureFiles(stagingDirectory);
  await executeFile('zip', ['-qr', archivePath, 'Your archive.html', 'data'], {
    cwd: stagingDirectory,
  });

  return {
    archivePath,
    sourceDirectoryPath,
  };
};

const writeFixtureFiles = async (stagingDirectory: string): Promise<void> => {
  await writeTextFile(join(stagingDirectory, 'Your archive.html'), '<html></html>\n');
  await writeTextFile(join(stagingDirectory, 'data/README.txt'), 'Twitter fixture archive\n');

  await writeTextFile(
    join(stagingDirectory, 'data/manifest.js'),
    `window.__THAR_CONFIG = ${JSON.stringify(buildManifest(), null, 2)};\n`,
  );

  await Promise.all(
    REQUIRED_DATASET_FILES.map(async (descriptor) => {
      const rows = buildDatasetRows(descriptor.datasetKey);
      await writeTextFile(
        join(stagingDirectory, descriptor.fileName),
        `window.${descriptor.globalName} = ${JSON.stringify(rows, null, 2)};\n`,
      );
    }),
  );

  await writeTextFile(
    join(
      stagingDirectory,
      `data/tweets_media/${TWITTER_FIXTURE.tweetWithMediaId}-tweet-photo.jpg`,
    ),
    'tweet-media',
  );
  await writeTextFile(
    join(
      stagingDirectory,
      `data/direct_messages_media/${TWITTER_FIXTURE.directMessageWithMediaId}-direct-photo.jpg`,
    ),
    'direct-media',
  );
};

const buildManifest = (): Record<string, unknown> => ({
  userInfo: {
    accountId: TWITTER_FIXTURE.primaryAccountId,
    userName: TWITTER_FIXTURE.primaryUsername,
    displayName: 'Primary User',
  },
  archiveInfo: {
    sizeBytes: '4096',
    generationDate: '2026-03-01T12:00:00.000Z',
    isPartialArchive: false,
    maxPartSizeBytes: '53687091200',
  },
  dataTypes: REQUIRED_DATASET_FILES.reduce<Record<string, unknown>>(
    (accumulator, descriptor) => ({
      ...accumulator,
      [descriptor.datasetKey]: {
        files: [
          {
            fileName: descriptor.fileName,
            globalName: descriptor.globalName,
            count: String(buildDatasetRows(descriptor.datasetKey).length),
          },
        ],
        ...(descriptor.mediaDirectory === undefined
          ? {}
          : {
              mediaDirectory: descriptor.mediaDirectory,
            }),
      },
    }),
    {},
  ),
});

const buildDatasetRows = (datasetKey: FixtureDatasetFile['datasetKey']) => {
  switch (datasetKey) {
    case 'account':
      return [
        {
          account: {
            email: 'primary@example.com',
            createdVia: 'oauth:fixture',
            username: TWITTER_FIXTURE.primaryUsername,
            accountId: TWITTER_FIXTURE.primaryAccountId,
            createdAt: '2019-01-01T12:00:00.000Z',
            accountDisplayName: 'Primary User',
          },
        },
      ];
    case 'profile':
      return [
        {
          profile: {
            description: {
              bio: 'Fixture bio',
              website: 'https://example.com',
              location: 'Example City',
            },
            avatarMediaUrl: 'https://pbs.twimg.com/profile_images/fixture/avatar.jpg',
          },
        },
      ];
    case 'tweets':
      return [
        {
          tweet: {
            id_str: TWITTER_FIXTURE.tweetWithMediaId,
            id: TWITTER_FIXTURE.tweetWithMediaId,
            created_at: 'Mon Jan 01 12:00:00 +0000 2024',
            full_text:
              'Hello @buddy_2000 https://t.co/link https://t.co/tweetMedia',
            lang: 'en',
            source:
              '<a href="http://twitter.com/download/iphone" rel="nofollow">Twitter for iPhone</a>',
            entities: {
              user_mentions: [
                {
                  name: 'Buddy Example',
                  screen_name: TWITTER_FIXTURE.buddyUsername,
                  id_str: TWITTER_FIXTURE.buddyAccountId,
                  id: TWITTER_FIXTURE.buddyAccountId,
                  indices: ['6', '17'],
                },
              ],
              urls: [
                {
                  url: 'https://t.co/link',
                  expanded_url: 'https://example.com/post',
                  display_url: 'example.com/post',
                },
              ],
              media: [
                {
                  id_str: '7001',
                  id: '7001',
                  url: 'https://t.co/tweetMedia',
                  media_url_https: 'https://pbs.twimg.com/media/tweet-photo.jpg',
                  expanded_url: 'https://x.com/primary/status/2001/photo/1',
                  display_url: 'pic.x.com/tweetMedia',
                  type: 'photo',
                  sizes: {
                    large: {
                      w: '1200',
                      h: '800',
                    },
                  },
                },
              ],
            },
            extended_entities: {
              media: [
                {
                  id_str: '7001',
                  id: '7001',
                  url: 'https://t.co/tweetMedia',
                  media_url_https: 'https://pbs.twimg.com/media/tweet-photo.jpg',
                  expanded_url: 'https://x.com/primary/status/2001/photo/1',
                  display_url: 'pic.x.com/tweetMedia',
                  type: 'photo',
                  sizes: {
                    large: {
                      w: '1200',
                      h: '800',
                    },
                  },
                },
              ],
            },
          },
        },
        {
          tweet: {
            id_str: TWITTER_FIXTURE.replyTweetId,
            id: TWITTER_FIXTURE.replyTweetId,
            created_at: 'Mon Jan 01 12:05:00 +0000 2024',
            full_text: '@buddy_2000 Thanks for the coffee',
            lang: 'en',
            in_reply_to_status_id_str: TWITTER_FIXTURE.tweetWithMediaId,
            in_reply_to_user_id_str: TWITTER_FIXTURE.buddyAccountId,
            in_reply_to_screen_name: TWITTER_FIXTURE.buddyUsername,
            entities: {
              user_mentions: [
                {
                  name: 'Buddy Example',
                  screen_name: TWITTER_FIXTURE.buddyUsername,
                  id_str: TWITTER_FIXTURE.buddyAccountId,
                  id: TWITTER_FIXTURE.buddyAccountId,
                  indices: ['0', '11'],
                },
              ],
              urls: [],
            },
          },
        },
      ];
    case 'noteTweet':
      return [
        {
          noteTweet: {
            noteTweetId: TWITTER_FIXTURE.noteTweetId,
            createdAt: '2024-01-02T08:00:00.000Z',
            updatedAt: '2024-01-02T09:00:00.000Z',
            lifecycle: {
              name: 'Active',
            },
            core: {
              text: 'Following up with @buddy_2000 on the prototype design.',
              mentions: [
                {
                  screenName: TWITTER_FIXTURE.buddyUsername,
                },
              ],
              urls: [],
            },
          },
        },
      ];
    case 'like':
      return [
        {
          like: {
            tweetId: TWITTER_FIXTURE.likeTweetId,
            fullText: 'Liked memo about prototypes',
            expandedUrl: 'https://twitter.com/i/web/status/4001',
          },
        },
      ];
    case 'directMessages':
      return [
        {
          dmConversation: {
            conversationId: TWITTER_FIXTURE.directConversationId,
            messages: [
              {
                messageCreate: {
                  recipientId: TWITTER_FIXTURE.buddyAccountId,
                  senderId: TWITTER_FIXTURE.primaryAccountId,
                  id: TWITTER_FIXTURE.directMessageWithMediaId,
                  createdAt: '2024-01-03T09:00:00.000Z',
                  text: 'Photo from the meetup https://t.co/dmMedia',
                  urls: [
                    {
                      url: 'https://t.co/dmMedia',
                      expanded: 'https://twitter.com/messages/media/5001',
                      display: 'pic.twitter.com/dmMedia',
                    },
                  ],
                  mediaUrls: [
                    'https://ton.twitter.com/dm/5001/direct-photo.jpg',
                  ],
                  reactions: [],
                  editHistory: [],
                },
              },
              {
                messageCreate: {
                  recipientId: TWITTER_FIXTURE.primaryAccountId,
                  senderId: TWITTER_FIXTURE.buddyAccountId,
                  id: TWITTER_FIXTURE.directMessageReplyId,
                  createdAt: '2024-01-03T09:05:00.000Z',
                  text: 'Looks good',
                  urls: [],
                  mediaUrls: [],
                  reactions: [],
                  editHistory: [],
                },
              },
            ],
          },
        },
      ];
    case 'directMessagesGroup':
      return [
        {
          dmConversation: {
            conversationId: TWITTER_FIXTURE.groupConversationId,
            messages: [
              {
                joinConversation: {
                  initiatingUserId: TWITTER_FIXTURE.primaryAccountId,
                  participantsSnapshot: [
                    TWITTER_FIXTURE.primaryAccountId,
                    TWITTER_FIXTURE.buddyAccountId,
                    TWITTER_FIXTURE.groupMemberAccountId,
                  ],
                  createdAt: '2024-01-04T10:00:00.000Z',
                },
              },
              {
                conversationNameUpdate: {
                  initiatingUserId: TWITTER_FIXTURE.primaryAccountId,
                  name: 'Project Chat',
                  createdAt: '2024-01-04T10:01:00.000Z',
                },
              },
            ],
          },
        },
        {
          dmConversation: {
            conversationId: TWITTER_FIXTURE.groupConversationId,
            messages: [
              {
                participantsJoin: {
                  initiatingUserId: TWITTER_FIXTURE.primaryAccountId,
                  userIds: [TWITTER_FIXTURE.newGroupMemberAccountId],
                  createdAt: '2024-01-04T10:02:00.000Z',
                },
              },
              {
                messageCreate: {
                  senderId: TWITTER_FIXTURE.groupMemberAccountId,
                  id: TWITTER_FIXTURE.groupMessageId,
                  createdAt: '2024-01-04T10:03:00.000Z',
                  text: 'Prototype is ready',
                  urls: [],
                  mediaUrls: [],
                  reactions: [],
                  editHistory: [],
                },
              },
            ],
          },
        },
      ];
    case 'messageEvent':
      return [
        {
          messageEvent: {
            senderId: TWITTER_FIXTURE.primaryAccountId,
            conversationId: `${TWITTER_FIXTURE.buddyAccountId}:${TWITTER_FIXTURE.primaryAccountId}`,
            messageId: 'sidecar-1',
            createdAtMsec: '1704362700000',
            detail: {
              markConversationReadEvent: {
                seenUntilSequenceId: TWITTER_FIXTURE.directMessageReplyId,
                seenAtMillis: '1704362700000',
              },
            },
          },
        },
      ];
    case 'follower':
      return [
        {
          follower: {
            accountId: TWITTER_FIXTURE.groupMemberAccountId,
            userLink: `https://twitter.com/intent/user?user_id=${TWITTER_FIXTURE.groupMemberAccountId}`,
          },
        },
      ];
    case 'following':
      return [
        {
          following: {
            accountId: TWITTER_FIXTURE.newGroupMemberAccountId,
            userLink: `https://twitter.com/intent/user?user_id=${TWITTER_FIXTURE.newGroupMemberAccountId}`,
          },
        },
      ];
    case 'block':
      return [
        {
          blocking: {
            accountId: '5000',
            userLink: 'https://twitter.com/intent/user?user_id=5000',
          },
        },
      ];
    case 'mute':
      return [
        {
          muting: {
            accountId: '6000',
            userLink: 'https://twitter.com/intent/user?user_id=6000',
          },
        },
      ];
    case 'screenNameChange':
    case 'verified':
    case 'phoneNumber':
    case 'emailAddressChange':
      return [];
  }
};

const writeTextFile = async (
  path: string,
  content: string,
): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
};
