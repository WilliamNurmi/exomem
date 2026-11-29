import { PrismaClient } from '@prisma/client';

import {
  buildMessengerTextUnits,
  MessengerTextUnitInput,
  renderTextUnitsAsBodyText,
} from '../chunking/adapters/messenger';
import { sha256Hex } from '../shared/hash';
import { normalizeText } from '../shared/text-normalization';

import { ThreadAggregation } from './types';

const MESSENGER_TOMBSTONE_DISPLAY_NAMES = new Set([
  'facebook user',
  'instagram user',
  'instagrammer',
  '[unknown_sender]',
]);

export const isMessengerTombstoneDisplayName = (displayName: string): boolean => {
  const normalizedLower = normalizeText(displayName).normalizedText.toLowerCase();

  return normalizedLower.length === 0 || MESSENGER_TOMBSTONE_DISPLAY_NAMES.has(normalizedLower);
};

interface TranscriptLine extends MessengerTextUnitInput {
  readonly observedSpeaker: string;
  readonly observationSignature?: string | null;
}

type StoredLine = Omit<TranscriptLine, 'threadPath'>;

const loadStoredLines = (prisma: PrismaClient, collectionId: string) =>
  prisma.$queryRaw<readonly StoredLine[]>`
    SELECT r.external_id AS "sourceMessageKey", rv.id AS "sourceRecordVersionId",
           r.source_order_key AS "sourceOrderKey", r.occurred_at AS "occurredAt",
           rv.metadata->>'observation_signature' AS "observationSignature",
           COALESCE(rv.body_text, '') AS "normalizedText",
           COALESCE(rv.metadata->>'sender_display_name', '[unknown_sender]') AS "observedSpeaker",
           COALESCE(i.display_name, rv.metadata->>'sender_display_name', '[unknown_sender]') AS "speakerName"
    FROM active_records r
    JOIN record_versions rv ON rv.id = r.current_version_id
    LEFT JOIN active_person_identities i ON i.id = r.author_identity_id
    WHERE r.collection_id = ${collectionId}::uuid AND r.record_type_key = 'messenger_message'
  `;

export const buildThreadTranscript = async (
  prisma: PrismaClient,
  thread: ThreadAggregation,
  collectionId?: string
) => {
  const stored = collectionId === undefined ? [] : await loadStoredLines(prisma, collectionId);
  const incomingKeys = new Set(thread.messages.map((message) => message.sourceMessageKey));
  const storedByKey = new Map(stored.map((line) => [line.sourceMessageKey, line]));
  const incoming = thread.messages.map<TranscriptLine>((message) => ({
    sourceMessageKey: message.sourceMessageKey,
    sourceRecordVersionId: '',
    sourceOrderKey: message.sourceOrderKey,
    occurredAt: message.occurredAt,
    normalizedText:
      message.normalizedContent || storedByKey.get(message.sourceMessageKey)?.normalizedText || '',
    observedSpeaker: message.senderDisplayName,
    observationSignature: message.observation?.signature,
    speakerName: isMessengerTombstoneDisplayName(message.senderDisplayName)
      ? (storedByKey.get(message.sourceMessageKey)?.speakerName ?? message.senderDisplayName)
      : message.senderDisplayName,
    threadPath: thread.threadPath,
  }));
  // An export can omit or blank individual messages inside a thread it still contains.
  const retained = stored
    .filter((line) => !incomingKeys.has(line.sourceMessageKey))
    .map((line) => ({
      ...line,
      speakerName: isMessengerTombstoneDisplayName(line.observedSpeaker)
        ? line.speakerName
        : line.observedSpeaker,
      threadPath: thread.threadPath,
    }));
  const lines = [...incoming, ...retained].sort(
    (left, right) =>
      left.occurredAt.getTime() - right.occurredAt.getTime() ||
      right.sourceOrderKey.localeCompare(left.sourceOrderKey) ||
      left.sourceMessageKey.localeCompare(right.sourceMessageKey)
  );
  const units = buildMessengerTextUnits(lines);
  return {
    priorText: new Map(stored.map((line) => [line.sourceMessageKey, line.normalizedText])),
    units,
    bodyText: renderTextUnitsAsBodyText(units),
    messageCount: lines.length,
    startAt: lines[0]?.occurredAt ?? null,
    endAt: lines[lines.length - 1]?.occurredAt ?? null,
    // Identical rendered text can link to different messages or revised sender metadata.
    sourceSignature: sha256Hex(
      JSON.stringify(
        lines.map((line) =>
          line.observationSignature
            ? [line.sourceMessageKey, line.observedSpeaker, line.observationSignature]
            : [line.sourceMessageKey, line.observedSpeaker]
        )
      )
    ),
  };
};
