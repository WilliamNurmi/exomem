import { z } from 'zod';

export interface MemoTranscript {
  readonly engine: 'voice_memos' | 'apple_dictation';
  readonly raw: string;
  readonly text: string;
  readonly locale: string | null;
}

const runList = z.array(z.unknown());
const applePayload = z.object({
  attributedString: z.union([z.string(), runList, z.object({ runs: runList })]),
  locale: z.union([z.string(), z.object({ identifier: z.string() })]).nullish(),
});

export const parseEmbeddedTranscript = (raw: string): MemoTranscript => {
  const payload = applePayload.parse(JSON.parse(raw));
  const attributed = payload.attributedString;
  const runs =
    typeof attributed === 'string' ? [] : Array.isArray(attributed) ? attributed : attributed.runs;
  if (runs.length % 2 !== 0 || runs.some((value, i) => i % 2 === 0 && typeof value !== 'string')) {
    throw new Error(
      'Unsupported Apple attributed-string runs. Keep the original recording and update the importer.'
    );
  }
  const text =
    typeof attributed === 'string' ? attributed : runs.filter((_, i) => i % 2 === 0).join('');
  const locale = typeof payload.locale === 'string' ? payload.locale : payload.locale?.identifier;
  return { engine: 'voice_memos', raw, text: text.trim(), locale: locale ?? null };
};

const dictationPayload = z.object({
  schemaVersion: z.literal(1),
  engine: z.literal('apple_dictation'),
  audioSHA256: z.string(),
  locale: z.string().min(1),
  text: z.string(),
});

export const parseDictationTranscript = (raw: string, checksum: string): MemoTranscript => {
  const payload = dictationPayload.parse(JSON.parse(raw));
  if (payload.audioSHA256 !== checksum) {
    throw new Error(
      'Apple Speech sidecar does not match the audio. Regenerate it for the current recording.'
    );
  }
  return { engine: payload.engine, raw, text: payload.text.trim(), locale: payload.locale };
};
