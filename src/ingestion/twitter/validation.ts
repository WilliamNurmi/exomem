import {
  ParsedTwitterAccount,
  ParsedTwitterDmConversationChunk,
  ParsedTwitterDmConversationEntry,
  ParsedTwitterLike,
  ParsedTwitterMediaEntity,
  ParsedTwitterMessageEvent,
  ParsedTwitterNoteTweet,
  ParsedTwitterProfile,
  ParsedTwitterTweet,
  TwitterDatasetPart,
} from './types';

export const parseSingletonAccount = (
  parts: readonly TwitterDatasetPart<unknown>[],
): ParsedTwitterAccount => {
  const rows = unwrapSingleWrapperObjectArray(parts, 'account', 'account');
  const [row] = rows;

  return {
    email: readRequiredString(row.email, 'account.email'),
    createdVia: readRequiredString(row.createdVia, 'account.createdVia'),
    username: readRequiredString(row.username, 'account.username'),
    accountId: readRequiredString(row.accountId, 'account.accountId'),
    createdAtRaw: readRequiredString(row.createdAt, 'account.createdAt'),
    createdAt: parseRequiredDate(
      readRequiredString(row.createdAt, 'account.createdAt'),
      'account.createdAt',
    ),
    accountDisplayName: readRequiredString(
      row.accountDisplayName,
      'account.accountDisplayName',
    ),
  };
};

export const parseSingletonProfile = (
  parts: readonly TwitterDatasetPart<unknown>[],
): ParsedTwitterProfile => {
  const rows = unwrapSingleWrapperObjectArray(parts, 'profile', 'profile');
  const [row] = rows;
  const description = readOptionalObject(row.description);

  return {
    bio: readOptionalString(description?.bio) ?? '',
    website: readOptionalString(description?.website) ?? '',
    location: readOptionalString(description?.location) ?? '',
    avatarMediaUrl: readOptionalString(row.avatarMediaUrl),
  };
};

export const parseTweets = (
  parts: readonly TwitterDatasetPart<unknown>[],
): readonly ParsedTwitterTweet[] =>
  unwrapWrapperObjectArray(parts, 'tweets', 'tweet').map((rowContext) => {
    const row = rowContext.payload;
    const createdAtRaw = readRequiredString(row.created_at, `${rowContext.context}.created_at`);
    const entities = readOptionalObject(row.entities);
    const extendedEntities = readOptionalObject(row.extended_entities);

    return {
      sourcePath: `${rowContext.sourcePath}#row:${rowContext.rowIndex}`,
      archiveEntryPath: rowContext.archiveEntryPath,
      rowIndex: rowContext.rowIndex,
      id:
        readOptionalString(row.id_str) ??
        readRequiredString(row.id, `${rowContext.context}.id`),
      createdAtRaw,
      createdAt: parseRequiredDate(createdAtRaw, `${rowContext.context}.created_at`),
      fullText: readRequiredString(row.full_text, `${rowContext.context}.full_text`),
      lang: readOptionalString(row.lang),
      source: readOptionalString(row.source),
      inReplyToStatusId:
        readOptionalString(row.in_reply_to_status_id_str) ??
        readOptionalString(row.in_reply_to_status_id),
      inReplyToUserId:
        readOptionalString(row.in_reply_to_user_id_str) ??
        readOptionalString(row.in_reply_to_user_id),
      inReplyToScreenName: readOptionalString(row.in_reply_to_screen_name),
      mentions: readArray(entities?.user_mentions, `${rowContext.context}.entities.user_mentions`)
        .map((mention, mentionIndex) => {
          if (!isPlainObject(mention)) {
            throw new Error(
              `${rowContext.context}.entities.user_mentions[${mentionIndex}] must be an object.`,
            );
          }

          return {
            accountId:
              readOptionalString(mention.id_str) ?? readOptionalString(mention.id),
            username: readOptionalString(mention.screen_name),
            displayName: readOptionalString(mention.name),
          };
        }),
      urls: readUrlArray(
        entities?.urls,
        `${rowContext.context}.entities.urls`,
        'expanded_url',
        'display_url',
      ),
      media: readMediaEntities({
        entities: entities?.media,
        extendedEntities: extendedEntities?.media,
        context: rowContext.context,
      }),
      editInfo: row.edit_info,
      payload: row,
    };
  });

export const parseNoteTweets = (
  parts: readonly TwitterDatasetPart<unknown>[],
): readonly ParsedTwitterNoteTweet[] =>
  unwrapWrapperObjectArray(parts, 'noteTweet', 'noteTweet').map((rowContext) => {
    const row = rowContext.payload;
    const core = readRequiredObject(row.core, `${rowContext.context}.core`);
    const createdAtRaw = readRequiredString(row.createdAt, `${rowContext.context}.createdAt`);
    const updatedAtRaw = readOptionalString(row.updatedAt);

    return {
      sourcePath: `${rowContext.sourcePath}#row:${rowContext.rowIndex}`,
      archiveEntryPath: rowContext.archiveEntryPath,
      rowIndex: rowContext.rowIndex,
      id: readRequiredString(row.noteTweetId, `${rowContext.context}.noteTweetId`),
      createdAtRaw,
      createdAt: parseRequiredDate(createdAtRaw, `${rowContext.context}.createdAt`),
      updatedAtRaw,
      updatedAt:
        updatedAtRaw === undefined
          ? undefined
          : parseRequiredDate(updatedAtRaw, `${rowContext.context}.updatedAt`),
      text: readRequiredString(core.text, `${rowContext.context}.core.text`),
      mentions: readArray(core.mentions, `${rowContext.context}.core.mentions`).map(
        (mention, mentionIndex) => {
          if (!isPlainObject(mention)) {
            throw new Error(
              `${rowContext.context}.core.mentions[${mentionIndex}] must be an object.`,
            );
          }

          return {
            username: readRequiredString(
              mention.screenName,
              `${rowContext.context}.core.mentions[${mentionIndex}].screenName`,
            ),
          };
        },
      ),
      urls: readArray(core.urls, `${rowContext.context}.core.urls`).map((urlValue, urlIndex) => {
        if (!isPlainObject(urlValue)) {
          throw new Error(`${rowContext.context}.core.urls[${urlIndex}] must be an object.`);
        }

        return {
          url: readOptionalString(urlValue.shortUrl) ?? readOptionalString(urlValue.url),
          expandedUrl: readOptionalString(urlValue.expandedUrl),
          displayUrl: readOptionalString(urlValue.displayUrl),
        };
      }),
      lifecycle: row.lifecycle,
      payload: row,
    };
  });

export const parseLikes = (
  parts: readonly TwitterDatasetPart<unknown>[],
): readonly ParsedTwitterLike[] =>
  unwrapWrapperObjectArray(parts, 'like', 'like').map((rowContext) => {
    const row = rowContext.payload;

    return {
      sourcePath: `${rowContext.sourcePath}#row:${rowContext.rowIndex}`,
      archiveEntryPath: rowContext.archiveEntryPath,
      partIndex: rowContext.partIndex,
      rowIndex: rowContext.rowIndex,
      tweetId: readRequiredString(row.tweetId, `${rowContext.context}.tweetId`),
      fullText: readOptionalString(row.fullText) ?? null,
      expandedUrl: readOptionalString(row.expandedUrl),
      payload: row,
    };
  });

export const parseDmConversationChunks = (
  parts: readonly TwitterDatasetPart<unknown>[],
  datasetKey: 'directMessages' | 'directMessagesGroup',
): readonly ParsedTwitterDmConversationChunk[] =>
  unwrapWrapperObjectArray(
    parts,
    datasetKey,
    'dmConversation',
  ).map((rowContext) => {
    const row = rowContext.payload;
    const conversationId = readRequiredString(
      row.conversationId,
      `${rowContext.context}.conversationId`,
    );
    const messages = readArray(row.messages, `${rowContext.context}.messages`);

    return {
      sourcePath: `${rowContext.sourcePath}#row:${rowContext.rowIndex}`,
      archiveEntryPath: rowContext.archiveEntryPath,
      rowIndex: rowContext.rowIndex,
      conversationId,
      events: messages.map((messageValue, messageIndex) =>
        parseDmConversationEntry({
          messageValue,
          context: `${rowContext.context}.messages[${messageIndex}]`,
          sourcePath: `${rowContext.sourcePath}#row:${rowContext.rowIndex}:message:${messageIndex}`,
        }),
      ),
    };
  });

export const parseMessageEvents = (
  parts: readonly TwitterDatasetPart<unknown>[],
): readonly ParsedTwitterMessageEvent[] =>
  unwrapWrapperObjectArray(parts, 'messageEvent', 'messageEvent').map((rowContext) => {
    const row = rowContext.payload;
    const createdAtRaw = readRequiredString(
      row.createdAtMsec,
      `${rowContext.context}.createdAtMsec`,
    );
    const conversationId = readRequiredString(
      row.conversationId,
      `${rowContext.context}.conversationId`,
    );

    return {
      sourcePath: `${rowContext.sourcePath}#row:${rowContext.rowIndex}`,
      archiveEntryPath: rowContext.archiveEntryPath,
      rowIndex: rowContext.rowIndex,
      stableEntryId:
        readOptionalString(row.messageId) ??
        `${conversationId}:${createdAtRaw}:${rowContext.rowIndex}`,
      conversationId,
      normalizedConversationId: normalizeMessageEventConversationId(conversationId),
      senderId: readRequiredString(row.senderId, `${rowContext.context}.senderId`),
      messageId: readRequiredString(row.messageId, `${rowContext.context}.messageId`),
      createdAtRaw,
      createdAt: parseRequiredDateFromEpochMillis(
        createdAtRaw,
        `${rowContext.context}.createdAtMsec`,
      ),
      detail: readRequiredObject(row.detail, `${rowContext.context}.detail`),
      sequenceId: readOptionalString(row.sequenceId),
      payload: row,
    };
  });

export const unwrapWrapperObjectArray = (
  parts: readonly TwitterDatasetPart<unknown>[],
  datasetKey: string,
  wrapperKey: string,
): readonly {
  readonly archiveEntryPath: string;
  readonly sourcePath: string;
  readonly partIndex: number;
  readonly rowIndex: number;
  readonly payload: Record<string, unknown>;
  readonly context: string;
}[] =>
  parts.flatMap((part) =>
    part.rows.map((rowValue, rowIndex) => {
      if (!isPlainObject(rowValue)) {
        throw new Error(
          `Twitter dataset ${datasetKey} part ${part.partIndex} row ${rowIndex} must be an object.`,
        );
      }

      const payload = rowValue[wrapperKey];

      if (!isPlainObject(payload)) {
        throw new Error(
          `Twitter dataset ${datasetKey} part ${part.partIndex} row ${rowIndex} is missing wrapper "${wrapperKey}".`,
        );
      }

      return {
        archiveEntryPath: part.archiveEntryPath,
        sourcePath: part.archiveEntryPath,
        partIndex: part.partIndex,
        rowIndex,
        payload,
        context: `${datasetKey}[part${part.partIndex}][${rowIndex}].${wrapperKey}`,
      };
    }),
  );

const unwrapSingleWrapperObjectArray = (
  parts: readonly TwitterDatasetPart<unknown>[],
  datasetKey: string,
  wrapperKey: string,
): readonly Record<string, unknown>[] => {
  const rows = unwrapWrapperObjectArray(parts, datasetKey, wrapperKey);

  if (rows.length !== 1) {
    throw new Error(
      `Twitter dataset ${datasetKey} expected exactly one ${wrapperKey} row but found ${rows.length}.`,
    );
  }

  return rows.map((row) => row.payload);
};

const parseDmConversationEntry = (input: {
  readonly messageValue: unknown;
  readonly context: string;
  readonly sourcePath: string;
}): ParsedTwitterDmConversationEntry => {
  if (!isPlainObject(input.messageValue)) {
    throw new Error(`${input.context} must be an object.`);
  }

  const messageObject = input.messageValue;
  const supportedKeys = [
    'messageCreate',
    'participantsJoin',
    'participantsLeave',
    'conversationNameUpdate',
    'joinConversation',
  ] as const;
  const presentKeys = supportedKeys.filter((key) =>
    isPlainObject(messageObject[key]),
  );

  if (presentKeys.length !== 1) {
    throw new Error(
      `${input.context} must contain exactly one supported DM event wrapper. Found: ${Object.keys(
        messageObject,
      ).join(', ')}`,
    );
  }

  const eventType = presentKeys[0];
  const payload = messageObject[eventType];

  if (!isPlainObject(payload)) {
    throw new Error(`${input.context}.${eventType} must be an object.`);
  }

  const createdAtRaw = readRequiredString(payload.createdAt, `${input.context}.${eventType}.createdAt`);
  const stableEntryId =
    eventType === 'messageCreate'
      ? readRequiredString(payload.id, `${input.context}.messageCreate.id`)
      : `${eventType}:${createdAtRaw}:${stableObjectKey(payload)}`;

  return {
    sourcePath: input.sourcePath,
    sourceTimestampRaw: createdAtRaw,
    sourceTimestamp: parseRequiredDate(createdAtRaw, `${input.context}.${eventType}.createdAt`),
    stableEntryId,
    eventType,
    payload,
  };
};

const readMediaEntities = (input: {
  readonly entities: unknown;
  readonly extendedEntities: unknown;
  readonly context: string;
}): readonly ParsedTwitterMediaEntity[] => {
  const mediaRows = [
    ...readArray(input.entities, `${input.context}.entities.media`),
    ...readArray(input.extendedEntities, `${input.context}.extended_entities.media`),
  ];
  const seenIds = new Set<string>();

  return mediaRows.flatMap((mediaValue, mediaIndex) => {
    if (!isPlainObject(mediaValue)) {
      throw new Error(`${input.context}.media[${mediaIndex}] must be an object.`);
    }

    const mediaId =
      readOptionalString(mediaValue.id_str) ?? readOptionalString(mediaValue.id);
    const dedupeKey =
      mediaId ??
      `${readOptionalString(mediaValue.media_url_https) ?? ''}:${readOptionalString(mediaValue.media_url) ?? ''}:${mediaIndex}`;

    if (seenIds.has(dedupeKey)) {
      return [];
    }

    seenIds.add(dedupeKey);

    const sizes = readOptionalObject(mediaValue.sizes);
    const large = readOptionalObject(sizes?.large);
    const width = readOptionalInteger(large?.w);
    const height = readOptionalInteger(large?.h);
    const videoInfo = readOptionalObject(mediaValue.video_info);
    const variants = readArray(videoInfo?.variants, `${input.context}.video_info.variants`)
      .map((variant, variantIndex) => {
        if (!isPlainObject(variant)) {
          throw new Error(
            `${input.context}.video_info.variants[${variantIndex}] must be an object.`,
          );
        }

        return readOptionalString(variant.url);
      })
      .filter((url): url is string => url !== undefined);

    return [
      {
        mediaId,
        urlToken: readOptionalString(mediaValue.url),
        mediaUrl: readOptionalString(mediaValue.media_url),
        mediaUrlHttps: readOptionalString(mediaValue.media_url_https),
        expandedUrl: readOptionalString(mediaValue.expanded_url),
        displayUrl: readOptionalString(mediaValue.display_url),
        type: readOptionalString(mediaValue.type),
        width,
        height,
        variantUrls: variants,
        payload: mediaValue,
      },
    ];
  });
};

const readUrlArray = (
  value: unknown,
  context: string,
  expandedKey: string,
  displayKey: string,
): readonly {
  readonly url: string;
  readonly expandedUrl?: string;
  readonly displayUrl?: string;
}[] =>
  readArray(value, context).map((urlValue, urlIndex) => {
    if (!isPlainObject(urlValue)) {
      throw new Error(`${context}[${urlIndex}] must be an object.`);
    }

    return {
      url: readRequiredString(urlValue.url, `${context}[${urlIndex}].url`),
      expandedUrl: readOptionalString(urlValue[expandedKey]),
      displayUrl: readOptionalString(urlValue[displayKey]),
    };
  });

export const normalizeMessageEventConversationId = (
  rawConversationId: string,
): string => {
  const trimmed = rawConversationId.trim();

  if (trimmed.startsWith('g') && trimmed.length > 1) {
    return trimmed.slice(1);
  }

  if (!trimmed.includes(':')) {
    return trimmed;
  }

  const participants = trimmed.split(':').map((part) => part.trim());

  if (participants.length !== 2 || participants.some((part) => part.length === 0)) {
    throw new Error(
      `Invalid message-event conversationId "${rawConversationId}". Expected "<a>:<b>" or "g<conversationId>".`,
    );
  }

  return participants.join('-');
};

const stableObjectKey = (value: Record<string, unknown>): string =>
  JSON.stringify(sortObjectDeep(value));

const sortObjectDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortObjectDeep);
  }

  if (!isPlainObject(value)) {
    return value;
  }

  return Object.keys(value)
    .sort((left, right) => left.localeCompare(right))
    .reduce<Record<string, unknown>>(
      (accumulator, key) => ({
        ...accumulator,
        [key]: sortObjectDeep(value[key]),
      }),
      {},
    );
};

export const readArray = (value: unknown, context: string): readonly unknown[] => {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value)) {
    throw new Error(`${context} must be an array when present.`);
  }

  return value;
};

export const readRequiredObject = (
  value: unknown,
  context: string,
): Record<string, unknown> => {
  if (!isPlainObject(value)) {
    throw new Error(`${context} must be an object.`);
  }

  return value;
};

export const readOptionalObject = (
  value: unknown,
): Record<string, unknown> | undefined =>
  isPlainObject(value) ? value : undefined;

export const readRequiredString = (
  value: unknown,
  context: string,
): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${context} must be a non-empty string.`);
  }

  return value;
};

export const readOptionalString = (
  value: unknown,
): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value : undefined;

export const readOptionalInteger = (
  value: unknown,
): number | undefined => {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value;
  }

  if (typeof value !== 'string' || value.trim().length === 0) {
    return undefined;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) ? parsed : undefined;
};

export const parseRequiredDate = (
  rawValue: string,
  context: string,
): Date => {
  const parsed = new Date(rawValue);

  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`${context} had invalid timestamp "${rawValue}".`);
  }

  return parsed;
};

export const parseRequiredDateFromEpochMillis = (
  rawValue: string,
  context: string,
): Date => {
  const parsed = Number.parseInt(rawValue, 10);

  if (!Number.isInteger(parsed)) {
    throw new Error(`${context} had invalid epoch-millis value "${rawValue}".`);
  }

  return new Date(parsed);
};

export const compareNumericStringLike = (left: string, right: string): number => {
  const normalizedLeft = left.trim();
  const normalizedRight = right.trim();

  if (
    /^\d+$/u.test(normalizedLeft) &&
    /^\d+$/u.test(normalizedRight) &&
    normalizedLeft.length !== normalizedRight.length
  ) {
    return normalizedLeft.length - normalizedRight.length;
  }

  return normalizedLeft.localeCompare(normalizedRight);
};

const isPlainObject = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
