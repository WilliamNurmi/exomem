import { TextUnit } from '../types';

export interface TranscriptSegmentInput {
  readonly segmentKey: string;
  readonly sourceRecordVersionId: string;
  readonly segmentIndex: number;
  readonly speakerName: string;
  readonly text: string;
  readonly startMs?: number;
  readonly endMs?: number;
}

export const buildTranscriptTextUnits = (
  segments: readonly TranscriptSegmentInput[],
): readonly TextUnit[] =>
  segments
    .slice()
    .sort((left, right) => left.segmentIndex - right.segmentIndex)
    .filter((segment) => segment.text.trim().length > 0)
    .reduce<{
      readonly units: readonly TextUnit[];
      readonly nextCharStart: number;
    }>(
      (accumulator, segment, unitIndex) => {
        const renderedText = renderTranscriptSegment(segment);
        const charStart = accumulator.nextCharStart;
        const charEnd = charStart + renderedText.length;

        return {
          units: [
            ...accumulator.units,
            {
              unitKey: segment.segmentKey,
              unitIndex,
              sourceRecordVersionId: segment.sourceRecordVersionId,
              text: renderedText,
              charStart,
              charEnd,
              startMs: segment.startMs,
              endMs: segment.endMs,
              metadata: {
                speaker_name: segment.speakerName,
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

const renderTranscriptSegment = (
  segment: TranscriptSegmentInput,
): string => {
  const timestampSpan =
    segment.startMs !== undefined && segment.endMs !== undefined
      ? `[${segment.startMs}-${segment.endMs}] `
      : '';

  return `${timestampSpan}${segment.speakerName}: ${segment.text}`;
};
