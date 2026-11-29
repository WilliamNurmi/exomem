import { basename } from 'node:path';

import {
  buildMessengerMessageIdentityV2,
  buildThreadAggregations,
} from '../facebook-messenger/transform';
import { NormalizedMessage } from '../facebook-messenger/types';
import { sha256Hex } from '../shared/hash';
import { stableJsonStringify } from '../shared/stable-json';
import { normalizeText } from '../shared/text-normalization';

import { InstagramPage, PAGE_RAW_TYPE } from './archive';
import { decodeMetaText } from '../meta/text';

const NORMALIZATION_VERSION = 'instagram_message_v1';

const identifyEvent = (message: NormalizedMessage, original: Record<string, unknown>) => {
  const nativeId = original.message_id;
  if (
    (typeof nativeId === 'string' && nativeId.length) ||
    (typeof nativeId === 'number' && Number.isSafeInteger(nativeId))
  ) {
    return sha256Hex(stableJsonStringify({ message_id: String(nativeId) }));
  }
  const { share, call_duration, sticker, photos, videos, gifs, audio_files, files } =
    message.payload;
  // Exported URIs include the renameable thread path. Only the media filename identifies the attachment here.
  const attachments = [photos, videos, gifs, audio_files, files].map((items) =>
    items?.map((item) => basename(item.uri))
  );
  return sha256Hex(
    stableJsonStringify({
      content: message.rawContent,
      share: share?.link,
      attachments,
      sticker: sticker?.uri && basename(sticker.uri),
      call_duration,
    })
  );
};

export function buildInstagramThreads(pages: readonly InstagramPage[]) {
  const pagesByPath = new Map(pages.map((page) => [page.archivePath, page]));
  return buildThreadAggregations(pages).map((thread) => {
    const occurrences = new Map<string, number>();
    const messages = thread.messages.map((message) => {
      const pagePath = message.sourcePath.slice(0, message.sourcePath.lastIndexOf('#'));
      const page = pagesByPath.get(pagePath);
      if (!page) throw new Error(`Missing Instagram source page ${pagePath}.`);
      const original = page.originalMessages[message.messageIndexInFile];
      const fingerprint = identifyEvent(message, original);
      const timestampMs = message.occurredAt.getTime();
      const group = `${timestampMs}:${fingerprint}`;
      const occurrence = occurrences.get(group) ?? 0;
      occurrences.set(group, occurrence + 1);
      const identity = buildMessengerMessageIdentityV2({
        threadExternalId: page.threadId,
        timestampMs,
        rawContentSha256: fingerprint,
        occurrence,
      });
      const body = [
        message.rawContent,
        message.payload.share?.share_text,
        message.payload.share?.link,
      ].filter((value): value is string => Boolean(value));
      const exportedText = [...new Set(body)];
      const decodedText = exportedText.map(decodeMetaText);
      const normalized = normalizeText(decodedText.join('\n'));
      const decodedBytes = decodedText.some((text, index) => text !== exportedText[index]);
      return {
        ...message,
        ...identity,
        sourceOrderKey: `${identity.sourceOrderKey}:${fingerprint}`,
        senderDisplayName:
          normalizeText(decodeMetaText(message.senderRawName)).normalizedText || '[unknown_sender]',
        normalizedContent: normalized.normalizedText,
        normalizationSteps: decodedBytes
          ? ['decode_meta_utf8', ...normalized.normalizationSteps]
          : normalized.normalizationSteps,
        observation: {
          payload: original,
          normalizationVersion: NORMALIZATION_VERSION,
          signature: sha256Hex(
            stableJsonStringify({
              normalizationVersion: NORMALIZATION_VERSION,
              payload: original,
              thread_path: thread.threadPath,
              title: thread.threadTitle,
            })
          ),
          pageLink: {
            rawTypeKey: PAGE_RAW_TYPE,
            sourcePath: pagePath,
            derivationTypeKey: 'normalized_from_thread_page',
          },
        },
      };
    });
    return {
      ...thread,
      threadTitle: decodeMetaText(thread.threadTitle),
      participants: thread.participants.map(({ name }) => ({ name: decodeMetaText(name) })),
      messages,
    };
  });
}
