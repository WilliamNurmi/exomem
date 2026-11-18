// Privacy boundary checks over the files git tracks. Exomem is developed next to
// its owner's personal data, so everything committed must be free of it. The
// rules here are mechanical backstops for the conventions in AGENTS.md
// ("Privacy boundary"); they do not replace reading a diff before committing.

export type PrivacyRule = 'private-path' | 'home-path' | 'email' | 'denylist';

export interface PrivacyFinding {
  readonly rule: PrivacyRule;
  readonly file: string;
  // 1-based line of the match; null for path-level findings.
  readonly line: number | null;
  readonly match: string;
}

export interface DenylistEntry {
  readonly term: string;
  // Repository-relative path prefixes where the term is allowed to appear.
  readonly allowedPathPrefixes: readonly string[];
}

export interface TrackedTextFile {
  readonly file: string;
  readonly text: string;
}

// Folders that hold personal data, machine state or owner-only documents.
export const PRIVATE_PATH_PREFIXES = ['private/', 'local/', 'plans/', 'output/'] as const;

const DATA_PATH_PREFIX = 'data/';
const ALLOWED_DATA_PATH_PATTERN = /^data\/(?:README\.md|[^/]+\/\.gitkeep)$/u;
const PRIVATE_FILE_PATTERN = /(?:^|\/)\.env(?:\.(?!example$)[^/]*)?$/u;

// Placeholder account names used in fixtures, docs and CI.
const PLACEHOLDER_HOME_NAMES: ReadonlySet<string> = new Set([
  'example',
  'me',
  'owner',
  'runner',
  'sam',
  'tester',
  'user',
  'username',
  'you',
]);

const ALLOWED_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  'anthropic.com',
  'example.com',
  'example.net',
  'example.org',
  'exomem.io',
  'users.noreply.github.com',
]);

const HOME_PATH_PATTERN = /(?:\/Users|\/home)\/([A-Za-z0-9._-]+)/gu;
const EMAIL_PATTERN = /[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/gu;
const DENYLIST_COMMENT_PREFIX = '#';
const DENYLIST_ALLOW_SEPARATOR = '|';

export const isPrivatePath = (file: string): boolean =>
  PRIVATE_PATH_PREFIXES.some((prefix) => file.startsWith(prefix)) ||
  (file.startsWith(DATA_PATH_PREFIX) && !ALLOWED_DATA_PATH_PATTERN.test(file)) ||
  PRIVATE_FILE_PATTERN.test(file);

export const findPrivatePathFindings = (files: readonly string[]): readonly PrivacyFinding[] =>
  files
    .filter(isPrivatePath)
    .map((file) => ({ rule: 'private-path', file, line: null, match: file }));

// `term` or `term | allowed/path/prefix, another/prefix`; `#` starts a comment line.
export const parseDenylist = (text: string): readonly DenylistEntry[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith(DENYLIST_COMMENT_PREFIX))
    .map((line) => {
      const [term, allowed = ''] = line.split(DENYLIST_ALLOW_SEPARATOR);

      return {
        term: term.trim(),
        allowedPathPrefixes: allowed
          .split(',')
          .map((prefix) => prefix.trim())
          .filter((prefix) => prefix.length > 0),
      };
    })
    .filter((entry) => entry.term.length > 0);

export const findTextFindings = (
  input: TrackedTextFile,
  denylist: readonly DenylistEntry[],
): readonly PrivacyFinding[] =>
  // Files mix NFC and NFD Unicode forms (macOS-derived strings are NFD).
  input.text
    .normalize('NFC')
    .split('\n')
    .flatMap((lineText, index) => [
      ...findHomePathMatches(lineText).map((match) => toFinding('home-path', input.file, index, match)),
      ...findEmailMatches(lineText).map((match) => toFinding('email', input.file, index, match)),
      ...findDenylistMatches(lineText, input.file, denylist).map((match) =>
        toFinding('denylist', input.file, index, match),
      ),
    ]);

const toFinding = (rule: PrivacyRule, file: string, lineIndex: number, match: string): PrivacyFinding => ({
  rule,
  file,
  line: lineIndex + 1,
  match,
});

const findHomePathMatches = (lineText: string): readonly string[] =>
  [...lineText.matchAll(HOME_PATH_PATTERN)]
    .filter((match) => !PLACEHOLDER_HOME_NAMES.has(match[1].toLowerCase()))
    .map((match) => match[0]);

const findEmailMatches = (lineText: string): readonly string[] =>
  [...lineText.matchAll(EMAIL_PATTERN)]
    .filter((match) => !ALLOWED_EMAIL_DOMAINS.has(match[1].toLowerCase()))
    .map((match) => match[0]);

const findDenylistMatches = (
  lineText: string,
  file: string,
  denylist: readonly DenylistEntry[],
): readonly string[] =>
  denylist
    .filter((entry) => !entry.allowedPathPrefixes.some((prefix) => file.startsWith(prefix)))
    .filter((entry) => buildWholeTermPattern(entry.term).test(lineText))
    .map((entry) => entry.term);

// Whole-term, case-insensitive match that treats any letter or digit as a word character.
const buildWholeTermPattern = (term: string): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(term.normalize('NFC'))}(?![\\p{L}\\p{N}])`, 'iu');

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
