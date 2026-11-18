import { ResolvedRecordWithVersion } from '../refs';

import { normalizeNullableString } from '../summary';

export const renderAgentHeader = (input: {
  readonly resolved: ResolvedRecordWithVersion;
  readonly authorDisplayName?: string;
  readonly participantNames?: readonly string[];
}): string => {
  const occurredAt = input.resolved.record.occurredAt?.toISOString() ?? 'unknown';
  const source = input.resolved.record.source.key;
  const recordType = input.resolved.record.recordTypeKey;
  const title = normalizeNullableString(input.resolved.version.title);
  const participants =
    input.participantNames === undefined || input.participantNames.length === 0
      ? undefined
      : input.participantNames.join(', ');

  const lines = [
    `Source: ${source}`,
    `RecordType: ${recordType}`,
    `OccurredAt: ${occurredAt}`,
    `RecordId: ${input.resolved.record.id}`,
    `RecordVersionId: ${input.resolved.version.id}`,
  ];

  if (title !== undefined) {
    lines.push(`Title: ${title}`);
  }

  if (input.authorDisplayName !== undefined) {
    lines.push(`Author: ${input.authorDisplayName}`);
  }

  if (participants !== undefined) {
    lines.push(`Participants: ${participants}`);
  }

  return lines.map((line) => `- ${line}`).join('\n');
};
