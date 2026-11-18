import { RoamSyntaxKind, RoamSyntaxOccurrence } from './types';

interface SyntaxDraft {
  readonly kind: RoamSyntaxKind;
  readonly start: number;
  readonly end: number;
  readonly rawText: string;
  readonly aliasText?: string;
  readonly blockUid?: string;
  readonly pageTitle?: string;
}

interface Range {
  readonly start: number;
  readonly end: number;
}

const BLOCK_EMBED_REGEX = /\{\{\s*embed:\s*\(\(([A-Za-z0-9_-]+)\)\)\s*\}\}/g;
const PAGE_EMBED_STRICT_REGEX = /\{\{\s*embed:\s*\[\[([^\]]+)\]\]\s*\}\}/g;
const PAGE_EMBED_VARIANT_REGEX = /\{\{\s*embed:\s*\[\[([^\]]+)\]\][^}]*\}\}/g;
const BLOCK_ALIAS_REGEX = /\[([^\]]+)\]\(\(\(([A-Za-z0-9_-]+)\)\)\)/g;
const PAGE_ALIAS_REGEX = /\[([^\]]+)\]\(\[\[([^\]]+)\]\]\)/g;
const BLOCK_REF_REGEX = /\(\(([A-Za-z0-9_-]+)\)\)/g;
const PAGE_REF_REGEX = /\[\[([^\]]+)\]\]/g;
const TAG_BRACKET_REF_REGEX = /#\[\[([^\]]+)\]\]/g;
const TAG_REF_REGEX = /(^|\s)#([A-Za-z][A-Za-z0-9_/-]*)/gm;

export const parseRoamSyntaxOccurrences = (
  text: string,
): readonly RoamSyntaxOccurrence[] => {
  const drafts = [
    ...collectDrafts(text, BLOCK_EMBED_REGEX, (match, start) => ({
      kind: 'block_embed',
      start,
      end: start + match[0].length,
      rawText: match[0],
      blockUid: match[1],
    })),
    ...collectDrafts(text, PAGE_EMBED_STRICT_REGEX, (match, start) => ({
      kind: 'page_embed',
      start,
      end: start + match[0].length,
      rawText: match[0],
      pageTitle: normalizePageTitle(match[1]),
    })),
    ...collectDrafts(text, PAGE_EMBED_VARIANT_REGEX, (match, start) => ({
      kind: 'page_embed_variant',
      start,
      end: start + match[0].length,
      rawText: match[0],
      pageTitle: normalizePageTitle(match[1]),
    })),
    ...collectDrafts(text, BLOCK_ALIAS_REGEX, (match, start) => ({
      kind: 'block_alias',
      start,
      end: start + match[0].length,
      rawText: match[0],
      aliasText: normalizeAliasLabel(match[1]),
      blockUid: match[2],
    })),
    ...collectDrafts(text, PAGE_ALIAS_REGEX, (match, start) => ({
      kind: 'page_alias',
      start,
      end: start + match[0].length,
      rawText: match[0],
      aliasText: normalizeAliasLabel(match[1]),
      pageTitle: normalizePageTitle(match[2]),
    })),
    ...collectDrafts(text, BLOCK_REF_REGEX, (match, start) => ({
      kind: 'block_ref',
      start,
      end: start + match[0].length,
      rawText: match[0],
      blockUid: match[1],
    })),
    ...collectDrafts(text, PAGE_REF_REGEX, (match, start) => ({
      kind: 'page_ref',
      start,
      end: start + match[0].length,
      rawText: match[0],
      pageTitle: normalizePageTitle(match[1]),
    })),
    ...collectDrafts(text, TAG_BRACKET_REF_REGEX, (match, start) => ({
      kind: 'tag_ref',
      start,
      end: start + match[0].length,
      rawText: match[0],
      pageTitle: normalizePageTitle(match[1]),
    })),
    ...collectDrafts(text, TAG_REF_REGEX, (match, start) => ({
      kind: 'tag_ref',
      start: start + match[1].length,
      end: start + match[0].length,
      rawText: match[0].slice(match[1].length),
      pageTitle: normalizePageTitle(match[2]),
    })),
  ];

  const precedence = [
    'block_embed',
    'page_embed',
    'page_embed_variant',
    'block_alias',
    'page_alias',
    'block_ref',
    'page_ref',
    'tag_ref',
  ] as const;
  const precedenceRank = precedence.reduce<Record<string, number>>(
    (accumulator, kind, index) => ({
      ...accumulator,
      [kind]: index,
    }),
    {},
  );

  const orderedDrafts = drafts
    .slice()
    .sort(
      (left, right) =>
        left.start - right.start ||
        (precedenceRank[left.kind] ?? Number.MAX_SAFE_INTEGER) -
          (precedenceRank[right.kind] ?? Number.MAX_SAFE_INTEGER) ||
        (right.end - right.start) - (left.end - left.start),
    );

  const selected = orderedDrafts.reduce<readonly SyntaxDraft[]>(
    (accumulator, draft) =>
      overlapsWithAny(draft, accumulator)
        ? accumulator
        : [...accumulator, draft],
    [],
  );

  return selected
    .slice()
    .sort((left, right) => left.start - right.start || left.end - right.end)
    .map((draft) => ({
      kind: draft.kind,
      rawText: draft.rawText,
      start: draft.start,
      end: draft.end,
      aliasText: draft.aliasText,
      blockUid: draft.blockUid,
      pageTitle: draft.pageTitle,
    }));
};

export const isReferenceOnlyRoamText = (
  text: string,
  occurrences: readonly RoamSyntaxOccurrence[],
): boolean => {
  const nonSyntaxFragments = sliceByExcludedRanges(
    text,
    occurrences.map((occurrence) => ({
      start: occurrence.start,
      end: occurrence.end,
    })),
  );

  return nonSyntaxFragments
    .join('')
    .replace(/[\s\-–—.,;:!?()[\]{}<>"'`~|/\\]+/g, '')
    .trim().length === 0;
};

const collectDrafts = (
  text: string,
  regex: RegExp,
  toDraft: (match: RegExpMatchArray, start: number) => SyntaxDraft,
): readonly SyntaxDraft[] =>
  Array.from(text.matchAll(regex)).map((match) =>
    toDraft(match, match.index),
  );

const overlapsWithAny = (
  draft: Range,
  existingDrafts: readonly Range[],
): boolean =>
  existingDrafts.some(
    (existing) => draft.start < existing.end && existing.start < draft.end,
  );

const sliceByExcludedRanges = (
  text: string,
  ranges: readonly Range[],
): readonly string[] => {
  const ordered = ranges
    .slice()
    .sort((left, right) => left.start - right.start || left.end - right.end);

  const reduced = ordered.reduce<
    {
      readonly fragments: readonly string[];
      readonly cursor: number;
    }
  >(
    (accumulator, range) => {
      const boundedStart = Math.max(accumulator.cursor, range.start);
      const boundedEnd = Math.max(boundedStart, Math.min(text.length, range.end));
      const leadingFragment = text.slice(accumulator.cursor, boundedStart);

      return {
        fragments:
          leadingFragment.length === 0
            ? accumulator.fragments
            : [...accumulator.fragments, leadingFragment],
        cursor: boundedEnd,
      };
    },
    {
      fragments: [],
      cursor: 0,
    },
  );

  return reduced.fragments.concat(text.slice(Math.max(0, reduced.cursor)));
};

const normalizeAliasLabel = (value: string): string => value.trim();

const normalizePageTitle = (value: string): string => value.trim();
