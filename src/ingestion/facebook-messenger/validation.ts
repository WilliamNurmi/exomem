import { metaPage } from '../meta/page';
import {
  MessengerAttachmentReference,
  MessengerConversation,
  MessengerMessage,
  MessengerReaction,
  ParsedConversationFile,
} from './types';

import { MESSAGE_JSON_PATH_REGEX } from './archive';

export const parseMessageFileIndex = (archivePath: string): number => {
  const match = archivePath.match(MESSAGE_JSON_PATH_REGEX);

  if (!match) {
    throw new Error(`Invalid Messenger message path: ${archivePath}`);
  }

  return Number.parseInt(match[2], 10);
};

export const parseConversationFile = (
  archivePath: string,
  rawJson: string,
  archive?: string
): ParsedConversationFile => {
  const value = JSON.parse(rawJson) as unknown;
  const conversation = validateConversation(value, archivePath);

  return {
    ...(archive && isPlainObject(value) && Array.isArray(value.messages)
      ? {
          originalPage: metaPage(
            'messenger_thread_page_json',
            archivePath,
            rawJson,
            value,
            archive
          ),
          originalMessages: value.messages as Record<string, unknown>[],
        }
      : {}),
    archivePath,
    fileIndex: parseMessageFileIndex(archivePath),
    conversation,
  };
};

export const validateConversation = (
  value: unknown,
  archivePath: string,
): MessengerConversation => {
  if (!isPlainObject(value)) {
    throw new Error(`Conversation file ${archivePath} does not contain an object.`);
  }

  const title = readStringField(value, 'title', archivePath);
  const threadPath = readStringField(value, 'thread_path', archivePath);
  const participants = readParticipants(value.participants, archivePath);
  const messages = readMessages(value.messages, archivePath);
  const magicWords = readArray(value.magic_words, 'magic_words', archivePath);
  const isStillParticipant = readBooleanField(
    value,
    'is_still_participant',
    archivePath,
  );
  const isPending = readNullableBoolean(value, 'is_pending', archivePath);

  return {
    title,
    thread_path: threadPath,
    participants,
    messages,
    magic_words: magicWords,
    is_still_participant: isStillParticipant,
    is_pending: isPending,
  };
};

const readParticipants = (
  value: unknown,
  archivePath: string,
): readonly { readonly name: string }[] => {
  const participants = readArray(value, 'participants', archivePath);

  return participants.map((participant, participantIndex) => {
    if (!isPlainObject(participant)) {
      throw new Error(
        `Conversation file ${archivePath} has invalid participant at index ${participantIndex}.`,
      );
    }

    return {
      name: readAccountLabel(
        participant,
        'name',
        `${archivePath} participant ${participantIndex}`,
      ),
    };
  });
};

const readMessages = (
  value: unknown,
  archivePath: string,
): readonly MessengerMessage[] => {
  const messages = readArray(value, 'messages', archivePath);

  return messages.map((message, messageIndex) => {
    if (!isPlainObject(message)) {
      throw new Error(
        `Conversation file ${archivePath} has invalid message at index ${messageIndex}.`,
      );
    }

    const senderName = readAccountLabel(
      message,
      'sender_name',
      `${archivePath} message ${messageIndex}`,
    );
    const timestampMs = readNumberField(
      message,
      'timestamp_ms',
      `${archivePath} message ${messageIndex}`,
    );

    return {
      sender_name: senderName,
      timestamp_ms: timestampMs,
      content:
        typeof message.content === 'string' ? message.content : undefined,
      is_geoblocked_for_viewer:
        typeof message.is_geoblocked_for_viewer === 'boolean'
          ? message.is_geoblocked_for_viewer
          : undefined,
      is_unsent_image_by_messenger_kid_parent:
        typeof message.is_unsent_image_by_messenger_kid_parent === 'boolean'
          ? message.is_unsent_image_by_messenger_kid_parent
          : undefined,
      is_unsent: typeof message.is_unsent === 'boolean' ? message.is_unsent : undefined,
      missed: typeof message.missed === 'boolean' ? message.missed : undefined,
      call_duration:
        typeof message.call_duration === 'number'
          ? message.call_duration
          : undefined,
      ip: typeof message.ip === 'string' ? message.ip : undefined,
      reactions: readOptionalReactions(message.reactions, archivePath),
      photos: readOptionalAttachmentArray(message.photos, 'photos', archivePath),
      videos: readOptionalAttachmentArray(message.videos, 'videos', archivePath),
      gifs: readOptionalAttachmentArray(message.gifs, 'gifs', archivePath),
      audio_files: readOptionalAttachmentArray(
        message.audio_files,
        'audio_files',
        archivePath,
      ),
      files: readOptionalAttachmentArray(message.files, 'files', archivePath),
      sticker: isPlainObject(message.sticker)
        ? {
            uri:
              typeof message.sticker.uri === 'string'
                ? message.sticker.uri
                : undefined,
          }
        : undefined,
      share: isPlainObject(message.share)
        ? {
            link:
              typeof message.share.link === 'string'
                ? message.share.link
                : undefined,
            share_text:
              typeof message.share.share_text === 'string'
                ? message.share.share_text
                : undefined,
            original_content_owner:
              typeof message.share.original_content_owner === 'string'
                ? message.share.original_content_owner
                : undefined,
          }
        : undefined,
    };
  });
};

const readOptionalAttachmentArray = (
  value: unknown,
  fieldName: string,
  archivePath: string,
): readonly MessengerAttachmentReference[] | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const arrayValue = readArray(value, fieldName, archivePath);

  return arrayValue.map((entry, entryIndex) => {
    if (!isPlainObject(entry)) {
      throw new Error(
        `Conversation file ${archivePath} has invalid ${fieldName}[${entryIndex}] payload.`,
      );
    }

    return {
      uri: typeof entry.uri === 'string' ? entry.uri : '',
      creation_timestamp:
        typeof entry.creation_timestamp === 'number'
          ? entry.creation_timestamp
          : undefined,
    };
  });
};

const readOptionalReactions = (
  value: unknown,
  archivePath: string,
): readonly MessengerReaction[] | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (value === null) return undefined;
  const reactions = readArray(value, 'reactions', archivePath);

  return reactions.map((reaction, reactionIndex) => {
    if (!isPlainObject(reaction)) {
      throw new Error(
        `Conversation file ${archivePath} has invalid reactions[${reactionIndex}] payload.`,
      );
    }

    const reactionValue = readStringField(
      reaction,
      'reaction',
      `${archivePath} reactions[${reactionIndex}]`,
    );
    const actor = readAccountLabel(
      reaction,
      'actor',
      `${archivePath} reactions[${reactionIndex}]`,
    );

    return {
      reaction: reactionValue,
      actor,
      timestamp:
        typeof reaction.timestamp === 'number' ? reaction.timestamp : undefined,
    };
  });
};

const readAccountLabel = (value: Record<string, unknown>, key: string, context: string): string =>
  value[key] == null ? '' : readStringField(value, key, context);

const readStringField = (
  value: Record<string, unknown>,
  key: string,
  context: string,
): string => {
  const fieldValue = value[key];

  if (typeof fieldValue !== 'string') {
    throw new Error(`${context} is missing required string field "${key}".`);
  }

  return fieldValue;
};

const readBooleanField = (
  value: Record<string, unknown>,
  key: string,
  context: string,
): boolean => {
  const fieldValue = value[key];

  if (typeof fieldValue !== 'boolean') {
    throw new Error(`${context} is missing required boolean field "${key}".`);
  }

  return fieldValue;
};

const readNullableBoolean = (
  value: Record<string, unknown>,
  key: string,
  context: string,
): boolean | null | undefined => {
  const fieldValue = value[key];

  if (fieldValue === undefined) {
    return undefined;
  }

  if (fieldValue === null || typeof fieldValue === 'boolean') {
    return fieldValue;
  }

  throw new Error(`${context} has invalid "${key}" value.`);
};

const readNumberField = (
  value: Record<string, unknown>,
  key: string,
  context: string,
): number => {
  const fieldValue = value[key];

  if (typeof fieldValue !== 'number' || !Number.isFinite(fieldValue)) {
    throw new Error(`${context} is missing required number field "${key}".`);
  }

  return fieldValue;
};

const readArray = (
  value: unknown,
  fieldName: string,
  context: string,
): readonly unknown[] => {
  if (!Array.isArray(value)) {
    throw new Error(`${context} is missing required array field "${fieldName}".`);
  }

  return value;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
