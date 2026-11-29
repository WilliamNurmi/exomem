import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import { sha256Hex } from '../shared/hash';
import type { Witness } from './companions';
import { MusicMember } from './files';
import { appleTimestamp } from './history';

const reportNames = {
  recent_containers: 'Recently Played Containers',
  statistics: 'Play Statistics',
  top_content: 'Top Content',
} as const;
type ReportKind = keyof typeof reportNames;
export function isReport(member: MusicMember): member is MusicMember & { kind: ReportKind } {
  return Object.prototype.hasOwnProperty.call(reportNames, member.kind);
}

type ReportRow = Readonly<Record<string, string>>;

// Embed music and reporting fields. Administrative columns remain available in the original CSV.
function listeningField(field: string) {
  return (
    /\b(plays?|played|skips?|duration|hours?|genre|album|artist|track|container|content|period|count|rank|title|media type|station|playlist)\b/iu.test(
      field
    ) && !/\b(id|identifier|reference|account|device|address|token)\b/iu.test(field)
  );
}

function listeningFields(row: ReportRow) {
  return Object.fromEntries(
    Object.entries(row).filter(([field, value]) => value.trim() && listeningField(field))
  );
}

function reportDate(row: ReportRow, filename: string) {
  const value = row['last played date'] || row['last event end timestamp'] || row['date played'];
  if (!value) return { occurredAt: null, precision: null };
  const day = value.trim().replace(/^(\d{4})(\d{2})(\d{2})$/u, '$1-$2-$3');
  if (z.iso.date().safeParse(day).success)
    return { occurredAt: day + 'T00:00:00.000Z', precision: 'day' };
  return { occurredAt: appleTimestamp(value, filename), precision: 'timestamp' };
}

export function readReport(member: MusicMember & { kind: ReportKind }): Witness[] {
  const label = reportNames[member.kind];
  if (!member.textPayload.trim())
    throw new Error('Empty Apple Music report. Supply the original CSV header.');
  const rows = parse<ReportRow>(member.textPayload, {
    columns: (headers: string[]) => {
      if (!headers.some(listeningField))
        throw new Error(
          'Missing listening report columns in ' +
            member.metadata.filename +
            '. Supply the original Apple Music CSV.'
        );
      return headers;
    },
    bom: true,
    skip_empty_lines: true,
  });
  return rows.map((row) => {
    const columns = Object.fromEntries(
      Object.entries(row).map(([k, v]) => [k.trim().toLowerCase(), v.trim()])
    );
    const { occurredAt, precision } = reportDate(columns, member.metadata.filename);
    const subject =
      columns['container description'] ||
      columns['content name'] ||
      columns['track description'] ||
      columns.title ||
      columns['artist name'];
    // These are snapshots of aggregates. A changed row represents another reported value.
    const identity = Object.entries(columns).sort(([a], [b]) => a.localeCompare(b));
    return {
      paths: [member.sourcePath],
      observation: {
        recordTypeKey: 'apple_music_report_summary',
        externalId: sha256Hex(JSON.stringify([member.kind, identity])),
        title: subject ? label + ' — ' + subject : label,
        artist: null,
        album: null,
        occurredAt,
        startAt: null,
        endAt: null,
        durationMs: null,
        modality: columns['media type'] === 'VIDEO' ? 'VIDEO' : 'AUDIO',
        metadata: { summary_source: member.kind, precision, reported_fields: listeningFields(row) },
      },
    };
  });
}
