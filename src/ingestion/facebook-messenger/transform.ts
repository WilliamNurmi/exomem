import { sha256Hex } from '../shared/hash';
import { normalizeText } from '../shared/text-normalization';

import { extractMessengerThreadExternalIdFromThreadPath } from './thread-identifiers';
import {
  NormalizedMessage,
  ParsedConversationFile,
  ThreadAggregation,
} from './types';

/**
 * v1 message identity hashes pagination position (file index, index in file),
 * thread path (title-derived), and sender name — all of which drift across
 * export drops, so a newer dump would duplicate the overlapping history.
 * v2 identity is dump-stable: numeric thread id + timestamp + content hash,
 * with an occurrence index disambiguating identical (thread, ts, content)
 * tuples in source order.
 */
export type MessengerMessageIdentityVersion = 'v1' | 'v2';

export const MESSENGER_MESSAGE_IDENTITY_VERSION = 'v2';
export const MESSENGER_MESSAGE_IDENTITY_V2_PREFIX = 'msg_v2:';

export interface BuildThreadAggregationsOptions {
  readonly messageIdentityVersion?: MessengerMessageIdentityVersion;
}

export const buildThreadAggregations = (
  conversationFiles: readonly ParsedConversationFile[],
  options?: BuildThreadAggregationsOptions,
): readonly ThreadAggregation[] => {
  const messageIdentityVersion = options?.messageIdentityVersion ?? MESSENGER_MESSAGE_IDENTITY_VERSION;
  const groupedByThreadPath = conversationFiles.reduce<
    Map<string, readonly ParsedConversationFile[]>
  >((accumulator, conversationFile) => {
    const existing = accumulator.get(conversationFile.conversation.thread_path) ?? [];
    accumulator.set(conversationFile.conversation.thread_path, [
      ...existing,
      conversationFile,
    ]);

    return accumulator;
  }, new Map<string, readonly ParsedConversationFile[]>());

  return Array.from(groupedByThreadPath.entries())
    .map(([threadPath, files]) =>
      aggregateThreadConversations(threadPath, files, messageIdentityVersion),
    )
    .sort((left, right) => left.threadPath.localeCompare(right.threadPath));
};

const aggregateThreadConversations = (
  threadPath: string,
  files: readonly ParsedConversationFile[],
  messageIdentityVersion: MessengerMessageIdentityVersion,
): ThreadAggregation => {
  const referenceConversation = files[0].conversation;
  const messageContexts = files.flatMap((file) =>
    file.conversation.messages.map((message, messageIndexInFile) => ({
      file,
      message,
      messageIndexInFile,
    })),
  );

  const chronologicallySortedMessages = messageContexts
    .slice()
    .sort((left, right) => {
      if (left.file.fileIndex !== right.file.fileIndex) {
        return right.file.fileIndex - left.file.fileIndex;
      }

      if (left.messageIndexInFile !== right.messageIndexInFile) {
        return right.messageIndexInFile - left.messageIndexInFile;
      }

      return left.message.timestamp_ms - right.message.timestamp_ms;
    })
    .map((context) => toNormalizedMessage(context, threadPath, referenceConversation.title));
  const messages =
    messageIdentityVersion === 'v2'
      ? applyMessageIdentityV2(chronologicallySortedMessages, threadPath)
      : chronologicallySortedMessages;

  return {
    threadPath,
    threadTitle: referenceConversation.title,
    isPending: referenceConversation.is_pending ?? null,
    isStillParticipant: referenceConversation.is_still_participant,
    participants: referenceConversation.participants,
    messages,
  };
};

const toNormalizedMessage = (
  context: {
    readonly file: ParsedConversationFile;
    readonly message: ParsedConversationFile['conversation']['messages'][number];
    readonly messageIndexInFile: number;
  },
  threadPath: string,
  threadTitle: string,
): NormalizedMessage => {
  const senderNormalization = normalizeText(context.message.sender_name);
  const senderDisplayName =
    senderNormalization.normalizedText.length > 0
      ? senderNormalization.normalizedText
      : '[unknown_sender]';
  const rawContent = context.message.content ?? '';
  const contentNormalization = normalizeText(rawContent);
  const sourceOrderKey = `${context.file.fileIndex.toString().padStart(5, '0')}:${context.messageIndexInFile
    .toString()
    .padStart(8, '0')}`;
  const sourceMessageKeyHash = sha256Hex(
    `${threadPath}|${context.file.fileIndex}|${context.messageIndexInFile}|${context.message.timestamp_ms}|${context.message.sender_name}|${rawContent}`,
  );

  return {
    sourceMessageKey: `${threadPath}:${context.message.timestamp_ms}:${sourceMessageKeyHash.slice(0, 16)}`,
    sourcePath: `${context.file.archivePath}#${context.messageIndexInFile}`,
    threadPath,
    threadTitle,
    messageFileIndex: context.file.fileIndex,
    messageIndexInFile: context.messageIndexInFile,
    sourceOrderKey,
    senderRawName: context.message.sender_name,
    senderDisplayName,
    occurredAt: new Date(context.message.timestamp_ms),
    rawContent,
    normalizedContent: contentNormalization.normalizedText,
    normalizationSteps: contentNormalization.normalizationSteps,
    payload: context.message,
    ...(context.file.originalPage
      ? {
          originalPayload: context.file.originalMessages?.[context.messageIndexInFile],
          originalPageLink: {
            rawTypeKey: context.file.originalPage.rawTypeKey,
            sourcePath: context.file.archivePath,
            derivationTypeKey: 'normalized_from_thread_page',
          },
        }
      : {}),
  };
};

export const buildMessengerMessageIdentityV2 = (input: {
  readonly threadExternalId: string;
  readonly timestampMs: number;
  readonly rawContentSha256: string;
  readonly occurrence: number;
}): {
  readonly sourceMessageKey: string;
  readonly sourceOrderKey: string;
} => ({
  sourceMessageKey: `${MESSENGER_MESSAGE_IDENTITY_V2_PREFIX}${input.threadExternalId}:${String(input.timestampMs)}:${input.rawContentSha256.slice(0, 16)}:${String(input.occurrence)}`,
  sourceOrderKey: `ts:${String(input.timestampMs).padStart(15, '0')}:occ:${String(input.occurrence).padStart(4, '0')}`,
});

const applyMessageIdentityV2 = (
  messages: readonly NormalizedMessage[],
  threadPath: string,
): readonly NormalizedMessage[] => {
  const threadExternalId = extractMessengerThreadExternalIdFromThreadPath(threadPath);
  const occurrenceByGroupKey = new Map<string, number>();

  return messages.map((message) => {
    const rawContentSha256 = sha256Hex(message.rawContent);
    const groupKey = `${String(message.occurredAt.getTime())}:${rawContentSha256.slice(0, 16)}`;
    const occurrence = occurrenceByGroupKey.get(groupKey) ?? 0;

    occurrenceByGroupKey.set(groupKey, occurrence + 1);

    const identity = buildMessengerMessageIdentityV2({
      threadExternalId,
      timestampMs: message.occurredAt.getTime(),
      rawContentSha256,
      occurrence,
    });

    return {
      ...message,
      sourceMessageKey: identity.sourceMessageKey,
      sourceOrderKey: identity.sourceOrderKey,
    };
  });
};
