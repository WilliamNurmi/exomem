import { TextUnit } from '../types';

export interface MessengerTextUnitInput {
  readonly sourceMessageKey: string;
  readonly sourceRecordVersionId: string;
  readonly sourceOrderKey: string;
  readonly occurredAt: Date;
  readonly speakerName: string;
  readonly normalizedText: string;
  readonly threadPath: string;
}

export const buildMessengerTextUnits = (
  messages: readonly MessengerTextUnitInput[],
): readonly TextUnit[] => {
  const ordered = messages
    .slice()
    .sort(
      (left, right) =>
        left.occurredAt.getTime() - right.occurredAt.getTime() ||
        right.sourceOrderKey.localeCompare(left.sourceOrderKey),
    );

  return ordered
    .filter((message) => message.normalizedText.trim().length > 0)
    .reduce<{
      readonly units: readonly TextUnit[];
      readonly nextCharStart: number;
    }>(
      (accumulator, message, unitIndex) => {
        const text = renderMessengerTextUnit(message);
        const charStart = accumulator.nextCharStart;
        const charEnd = charStart + text.length;

        return {
          units: [
            ...accumulator.units,
            {
              unitKey: message.sourceMessageKey,
              unitIndex,
              sourceRecordVersionId: message.sourceRecordVersionId,
              text,
              charStart,
              charEnd,
              startMs: message.occurredAt.getTime(),
              endMs: message.occurredAt.getTime(),
              metadata: {
                thread_path: message.threadPath,
                source_order_key: message.sourceOrderKey,
                speaker_name: message.speakerName,
                occurred_at_iso: message.occurredAt.toISOString(),
              },
            },
          ],
          nextCharStart: charEnd + 1,
        };
      },
      {
        units: [],
        nextCharStart: 0,
      },
    )
    .units;
};

export const renderMessengerTextUnit = (
  message: MessengerTextUnitInput,
): string =>
  `${renderMessengerSpeakerLabel(message.speakerName)}: ${message.normalizedText}`;

const renderMessengerSpeakerLabel = (speakerName: string): string => {
  const trimmed = speakerName.trim();

  if (trimmed.length === 0) {
    return 'Unknown';
  }
  // const firstWord = trimmed.split(/\s+/)[0];
  // return firstWord.length === 0 ? trimmed : firstWord;
  return trimmed;
};

export const renderTextUnitsAsBodyText = (
  units: readonly TextUnit[],
): string => units.map((unit) => unit.text).join('\n');
