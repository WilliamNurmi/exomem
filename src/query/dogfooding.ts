import { appendFileSync, existsSync, writeFileSync } from 'fs';
import { resolve } from 'path';

export const DOGFOODING_LOG_PATH = resolve(
  __dirname,
  '../../docs/dogfooding-log.md',
);

export const DOGFOODING_FINDING_KINDS = ['bug', 'friction', 'gap', 'idea', 'win'] as const;

export type DogfoodingFindingKind = (typeof DOGFOODING_FINDING_KINDS)[number];

export const DOGFOODING_NOTE =
  'Exomem is a PoC and its users are its testers: append one-line findings to the dogfooding log, newest last. Entry format: `- YYYY-MM-DD [kind] area — finding; suggestion if any. (context)` with kind bug|friction|gap|idea|win. The log is local-only (gitignored); if it is missing, create it with a "# Dogfooding Log" heading and an "## Open findings" section. If you cannot write local files, use the log_feedback tool or report the finding to the user instead.';

export const REMOTE_FEEDBACK_NOTE =
  'Problems or suggestions about the service itself can be recorded with the log_feedback tool as one line with kind bug|friction|gap|idea|win. exomem.io keeps feedback to improve the service, so entries must be redacted or contain only limited details the user has agreed to share.';

const DOGFOODING_LOG_SKELETON = '# Dogfooding Log\n\n## Open findings\n\n';
const ENTRY_FIELD_MAX_CHARS = {
  area: 60,
  finding: 500,
  context: 80,
} as const;

export interface DogfoodingEntry {
  readonly date: Date;
  readonly kind: DogfoodingFindingKind;
  readonly area: string;
  readonly finding: string;
  readonly context: string;
}

export const formatDogfoodingEntry = (entry: DogfoodingEntry): string =>
  `- ${entry.date.toISOString().slice(0, 10)} [${entry.kind}] ${toSingleLine(entry.area, ENTRY_FIELD_MAX_CHARS.area)} — ${toSingleLine(entry.finding, ENTRY_FIELD_MAX_CHARS.finding)} (${toSingleLine(entry.context, ENTRY_FIELD_MAX_CHARS.context)})`;

export const appendDogfoodingEntry = (
  entry: DogfoodingEntry,
  logPath: string = DOGFOODING_LOG_PATH,
): string => {
  const line = formatDogfoodingEntry(entry);

  if (!existsSync(logPath)) {
    writeFileSync(logPath, DOGFOODING_LOG_SKELETON, 'utf8');
  }

  appendFileSync(logPath, `${line}\n`, 'utf8');

  return line;
};

const toSingleLine = (value: string, maxChars: number): string => {
  const collapsed = value.replace(/\p{Cc}+/gu, ' ').replace(/\s+/gu, ' ').trim();

  return collapsed.length <= maxChars ? collapsed : `${collapsed.slice(0, maxChars - 1)}…`;
};
