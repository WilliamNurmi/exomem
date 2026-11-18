import matter from 'gray-matter';
import { basename, extname } from 'node:path';

import { normalizeText } from '../shared/text-normalization';

import {
  ObsidianBlockAnchor,
  ObsidianFrontmatter,
  ObsidianHeading,
  ObsidianLinkOccurrence,
  ObsidianMarkdownLinkOccurrence,
  ObsidianReadMarkdownFile,
  ObsidianTag,
  ObsidianTask,
  ParsedObsidianNote,
} from './types';

interface MarkdownLine {
  readonly lineNumber: number;
  readonly text: string;
}

interface AnchorCandidate {
  readonly anchorId: string;
  readonly lineNumber: number;
  readonly lineTextWithoutAnchor: string;
  readonly standalone: boolean;
}

interface ResolvedBlockText {
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly text: string;
  readonly sourceLines: readonly MarkdownLine[];
}

export const parseObsidianMarkdownFiles = (input: {
  readonly files: readonly ObsidianReadMarkdownFile[];
  readonly includeLlmWiki: boolean;
  readonly llmOwnedPathPrefixes: readonly string[];
  readonly includeExomemGenerated: boolean;
  readonly noteLimit?: number;
  readonly localTimezone: string;
}): {
  readonly notes: readonly ParsedObsidianNote[];
  readonly skippedLlmOwnedCount: number;
  readonly skippedExomemGeneratedCount: number;
} => {
  const parsedFiles = input.files.map((file) =>
    parseObsidianMarkdownFile(file, input.localTimezone)
  );
  const llmFilteredFiles = parsedFiles.filter(
    (note) => input.includeLlmWiki || !isLlmOwnedNote(note, input.llmOwnedPathPrefixes)
  );
  // exomem_generated notes are deterministic software output derived from
  // exomem's own records (e.g. recording transcripts); ingesting them back
  // would double-ingest their underlying source.
  const filteredFiles = llmFilteredFiles.filter(
    (note) => input.includeExomemGenerated || note.frontmatter.exomemGenerated === undefined
  );
  const limitedFiles =
    input.noteLimit === undefined ? filteredFiles : filteredFiles.slice(0, input.noteLimit);

  return {
    notes: limitedFiles,
    skippedLlmOwnedCount: parsedFiles.length - llmFilteredFiles.length,
    skippedExomemGeneratedCount: llmFilteredFiles.length - filteredFiles.length,
  };
};

// Generated content is llm-owned either explicitly (frontmatter llm_owned)
// or by living under a generated-content root; legacy generated notes often
// miss the frontmatter flag.
const isLlmOwnedNote = (
  note: ParsedObsidianNote,
  llmOwnedPathPrefixes: readonly string[]
): boolean =>
  note.frontmatter.llmOwned ||
  llmOwnedPathPrefixes.some((prefix) => note.sourcePath.startsWith(prefix));

export const parseObsidianMarkdownFile = (
  file: ObsidianReadMarkdownFile,
  localTimezone: string
): ParsedObsidianNote => {
  const parsed = matter(file.rawMarkdown);
  const bodyMarkdown = parsed.content;
  const frontmatter = parseFrontmatter(parsed.data);
  const bodyWithoutComments = stripObsidianComments(bodyMarkdown);
  const visibleLines = splitMarkdownLines(bodyWithoutComments.text);
  const syntaxLines = excludeFencedCodeLines(visibleLines);
  const headings = parseHeadings(syntaxLines);
  const blocks = parseBlockAnchors(syntaxLines, visibleLines, headings, file.relativePath);
  const links = parseWikilinks(syntaxLines, file.relativePath);
  const markdownLinks = parseMarkdownLinks(syntaxLines, file.relativePath);
  const tags = parseTags(syntaxLines);
  const tasks = parseTasks(syntaxLines);
  const title = resolveNoteTitle(file.relativePath, frontmatter);
  const bodyText = normalizeText(
    visibleLines.map((line) => removeBlockAnchorSyntax(line.text)).join('\n')
  ).normalizedText;

  return {
    sourcePath: file.relativePath,
    externalId: markdownExternalId(file.relativePath),
    title,
    frontmatter,
    rawMarkdown: file.rawMarkdown,
    bodyMarkdown,
    bodyText,
    contentSha256: file.sha256,
    sourceStat: file.postReadStat,
    occurredAt: resolveOccurredAt({
      relativePath: file.relativePath,
      frontmatter,
      stat: file.postReadStat,
      localTimezone,
    }),
    headings,
    blocks,
    links,
    markdownLinks,
    tasks,
    tags,
    commentCount: bodyWithoutComments.commentCount,
  };
};

export const markdownExternalId = (relativePath: string): string =>
  relativePath.replace(/\.md$/i, '');

export const stripObsidianComments = (
  text: string
): {
  readonly text: string;
  readonly commentCount: number;
} => {
  const matches = Array.from(text.matchAll(/%%[\s\S]*?%%/g));

  return {
    text: text.replace(/%%[\s\S]*?%%/g, hideObsidianComment),
    commentCount: matches.length,
  };
};

const hideObsidianComment = (comment: string): string => comment.replace(/[^\r\n]/gu, ' ');

export const removeBlockAnchorSyntax = (text: string): string =>
  text.replace(/(^|\s)\^[A-Za-z0-9_-]+\s*$/u, '').trimEnd();

const parseFrontmatter = (value: unknown): ObsidianFrontmatter => {
  const raw = isRecord(value) ? value : {};

  return {
    title: readOptionalString(raw.title),
    aliases: readStringList(raw.aliases ?? raw.alias),
    tags: readStringList(raw.tags ?? raw.tag),
    created: readOptionalDate(raw.created),
    updated: readOptionalDate(raw.updated),
    llmOwned: raw.llm_owned === true || raw.llmOwned === true,
    exomemGenerated: readExomemGeneratedMarker(raw.exomem_generated ?? raw.exomemGenerated),
    raw,
  };
};

const readExomemGeneratedMarker = (value: unknown): string | undefined => {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }

  return value === true ? 'unknown_generator' : undefined;
};

const parseHeadings = (lines: readonly MarkdownLine[]): readonly ObsidianHeading[] => {
  const mutatingHeadingStack: string[] = [];

  return lines.reduce<readonly ObsidianHeading[]>((accumulator, line) => {
    const headingMatch = line.text.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/u);

    if (headingMatch === null) {
      return accumulator;
    }

    const depth = headingMatch[1].length;
    const text = removeBlockAnchorSyntax(headingMatch[2]).trim();
    mutatingHeadingStack.splice(depth - 1, mutatingHeadingStack.length, text);

    return [
      ...accumulator,
      {
        lineNumber: line.lineNumber,
        depth,
        text,
        path: mutatingHeadingStack.slice(0, depth),
      },
    ];
  }, []);
};

const excludeFencedCodeLines = (lines: readonly MarkdownLine[]): readonly MarkdownLine[] => {
  let mutatingInFence = false;

  return lines.filter((line) => {
    if (isFenceBoundaryLine(line.text)) {
      mutatingInFence = !mutatingInFence;

      return false;
    }

    return !mutatingInFence;
  });
};

const isFenceBoundaryLine = (text: string): boolean => {
  const trimmed = text.trim();

  return trimmed.startsWith('```') || trimmed.startsWith('~~~');
};

const parseBlockAnchors = (
  anchorLines: readonly MarkdownLine[],
  sourceLines: readonly MarkdownLine[],
  headings: readonly ObsidianHeading[],
  sourcePath: string
): readonly ObsidianBlockAnchor[] => {
  const anchorCandidates = anchorLines.flatMap((line) => {
    const match = line.text.match(/(^|\s)\^([A-Za-z0-9_-]+)\s*$/u);

    if (match === null) {
      return [];
    }

    const lineTextWithoutAnchor = line.text.slice(0, match.index).trimEnd();

    return [
      {
        anchorId: match[2],
        lineNumber: line.lineNumber,
        lineTextWithoutAnchor,
        standalone: lineTextWithoutAnchor.trim().length === 0,
      },
    ];
  });

  return anchorCandidates.map((candidate, index) => {
    const resolvedText = resolveAnchorBlockText(sourceLines, candidate);
    const normalized = normalizeText(resolvedText.text);

    return {
      anchorId: candidate.anchorId,
      externalId: candidate.anchorId,
      pagePath: sourcePath,
      lineStart: resolvedText.lineStart,
      lineEnd: resolvedText.lineEnd,
      siblingIndex: index,
      listDepth: estimateListDepth(resolvedText.text),
      headingPath: resolveHeadingPath(headings, candidate.lineNumber),
      text: normalized.normalizedText,
      sourceLines: resolvedText.sourceLines,
      normalizationSteps: normalized.normalizationSteps,
    };
  });
};

const resolveAnchorBlockText = (
  lines: readonly MarkdownLine[],
  candidate: AnchorCandidate
): ResolvedBlockText => {
  const linesWithoutAnchor = lines.map((line) =>
    line.lineNumber === candidate.lineNumber
      ? {
          ...line,
          text: candidate.lineTextWithoutAnchor,
        }
      : line
  );
  const contentLineNumber = candidate.standalone
    ? resolvePreviousNonEmptyLineNumber(linesWithoutAnchor, candidate.lineNumber)
    : candidate.lineNumber;

  if (contentLineNumber === undefined) {
    return {
      lineStart: candidate.lineNumber,
      lineEnd: candidate.lineNumber,
      text: '',
      sourceLines: [],
    };
  }

  const sourceLines = resolveMarkdownBlockSourceLines(linesWithoutAnchor, contentLineNumber);

  return {
    lineStart: sourceLines[0]?.lineNumber ?? contentLineNumber,
    lineEnd: candidate.lineNumber,
    text: sourceLines.map((line) => line.text).join('\n'),
    sourceLines,
  };
};

const resolvePreviousNonEmptyLineNumber = (
  lines: readonly MarkdownLine[],
  anchorLineNumber: number
): number | undefined =>
  lines
    .filter((line) => line.lineNumber < anchorLineNumber)
    .slice()
    .reverse()
    .find((line) => line.text.trim().length > 0)?.lineNumber;

const resolveMarkdownBlockSourceLines = (
  lines: readonly MarkdownLine[],
  contentLineNumber: number
): readonly MarkdownLine[] => {
  const contentLine = lines.find((line) => line.lineNumber === contentLineNumber);

  if (contentLine === undefined) {
    return [];
  }

  const listStartLineNumber = resolveContainingListItemStartLineNumber(lines, contentLine);
  const sourceStartLineNumber =
    listStartLineNumber ?? resolveParagraphStartLineNumber(lines, contentLineNumber);

  return lines.filter(
    (line) => line.lineNumber >= sourceStartLineNumber && line.lineNumber <= contentLineNumber
  );
};

const resolveContainingListItemStartLineNumber = (
  lines: readonly MarkdownLine[],
  contentLine: MarkdownLine
): number | undefined => {
  const contentListMarker = parseListMarker(contentLine.text);

  if (contentListMarker !== undefined) {
    return contentLine.lineNumber;
  }

  const contentIndent = countLeadingWhitespaceColumns(contentLine.text);

  if (contentIndent === 0 || contentLine.text.trim().length === 0) {
    return undefined;
  }

  return lines
    .filter((line) => line.lineNumber < contentLine.lineNumber)
    .slice()
    .reverse()
    .map((line) => ({
      line,
      marker: parseListMarker(line.text),
    }))
    .find(
      (candidate) =>
        candidate.marker !== undefined && candidate.marker.indentColumns < contentIndent
    )?.line.lineNumber;
};

const resolveParagraphStartLineNumber = (
  lines: readonly MarkdownLine[],
  contentLineNumber: number
): number => {
  const previousLines = lines
    .filter((line) => line.lineNumber <= contentLineNumber)
    .slice()
    .reverse();
  const collected = previousLines.reduce<{
    readonly blocked: boolean;
    readonly values: readonly MarkdownLine[];
  }>(
    (accumulator, line) => {
      if (accumulator.blocked) {
        return accumulator;
      }

      if (line.lineNumber !== contentLineNumber && isParagraphBoundaryLine(line.text)) {
        return {
          ...accumulator,
          blocked: true,
        };
      }

      return {
        blocked: false,
        values: [line, ...accumulator.values],
      };
    },
    {
      blocked: false,
      values: [],
    }
  );

  return collected.values[0]?.lineNumber ?? contentLineNumber;
};

const isParagraphBoundaryLine = (text: string): boolean =>
  text.trim().length === 0 ||
  /^(#{1,6})\s+/u.test(text) ||
  parseListMarker(text) !== undefined ||
  isFenceBoundaryLine(text);

const parseListMarker = (text: string): { readonly indentColumns: number } | undefined => {
  const match = text.match(/^(\s*)(?:[-*+]|\d+[.)])\s+/u);

  return match === null
    ? undefined
    : {
        indentColumns: countLeadingWhitespaceColumns(match[1]),
      };
};

const countLeadingWhitespaceColumns = (text: string): number =>
  (text.match(/^\s*/u)?.[0] ?? '').replace(/\t/gu, '  ').length;

const parseWikilinks = (
  lines: readonly MarkdownLine[],
  sourcePath: string
): readonly ObsidianLinkOccurrence[] =>
  lines.flatMap((line) =>
    Array.from(line.text.matchAll(/!?\[\[([^\]\n]+)\]\]/gu)).map((match) => {
      const rawText = match[0];
      const embed = rawText.startsWith('!');
      const parsedTarget = parseWikilinkTarget(match[1]);
      const startColumn = match.index;

      return {
        sourcePath,
        lineNumber: line.lineNumber,
        startColumn,
        endColumn: startColumn + rawText.length,
        rawText,
        rawTarget: match[1],
        targetPath: parsedTarget.targetPath,
        subpath: parsedTarget.subpath,
        alias: parsedTarget.alias,
        embed,
      };
    })
  );

const parseWikilinkTarget = (
  rawTarget: string
): {
  readonly targetPath: string;
  readonly subpath?: ObsidianLinkOccurrence['subpath'];
  readonly alias?: string;
} => {
  const [targetAndSubpath, ...aliasParts] = rawTarget.split('|');
  const alias = aliasParts.length === 0 ? undefined : aliasParts.join('|').trim();
  const hashIndex = targetAndSubpath.indexOf('#');
  const targetPath =
    hashIndex < 0 ? targetAndSubpath.trim() : targetAndSubpath.slice(0, hashIndex).trim();
  const rawSubpath = hashIndex < 0 ? undefined : targetAndSubpath.slice(hashIndex + 1).trim();

  return {
    targetPath,
    subpath:
      rawSubpath === undefined || rawSubpath.length === 0
        ? undefined
        : rawSubpath.startsWith('^')
          ? {
              kind: 'block',
              blockId: rawSubpath.slice(1),
            }
          : {
              kind: 'heading',
              heading: rawSubpath,
            },
    alias: alias === undefined || alias.length === 0 ? undefined : alias,
  };
};

const parseMarkdownLinks = (
  lines: readonly MarkdownLine[],
  sourcePath: string
): readonly ObsidianMarkdownLinkOccurrence[] =>
  lines.flatMap((line) =>
    Array.from(line.text.matchAll(/\[([^\]\n]+)\]\(([^)\n]+)\)/gu)).map((match) => ({
      sourcePath,
      lineNumber: line.lineNumber,
      rawText: match[0],
      label: match[1],
      href: match[2],
    }))
  );

const parseTags = (lines: readonly MarkdownLine[]): readonly ObsidianTag[] =>
  lines.flatMap((line) =>
    Array.from(line.text.matchAll(/(^|[^\w/])#([A-Za-z][A-Za-z0-9_/-]*)/gu))
      .filter((_match) => !line.text.startsWith('# '))
      .map((match) => ({
        tag: match[2],
        lineNumber: line.lineNumber,
      }))
  );

const parseTasks = (lines: readonly MarkdownLine[]): readonly ObsidianTask[] =>
  lines.flatMap((line) => {
    const match = line.text.match(/^(\s*)[-*+]\s+\[([ xX])\]\s+(.+)$/u);

    return match === null
      ? []
      : [
          {
            lineNumber: line.lineNumber,
            checked: match[2].toLowerCase() === 'x',
            text: match[3].trim(),
          },
        ];
  });

const splitMarkdownLines = (text: string): readonly MarkdownLine[] =>
  text.split(/\r?\n/u).map((line, index) => ({
    lineNumber: index + 1,
    text: line,
  }));

const resolveHeadingPath = (
  headings: readonly ObsidianHeading[],
  lineNumber: number
): readonly string[] => {
  const matchingHeadings = headings.filter((candidate) => candidate.lineNumber <= lineNumber);

  return matchingHeadings.length === 0 ? [] : matchingHeadings[matchingHeadings.length - 1].path;
};

const estimateListDepth = (text: string): number => {
  const match = text.match(/^(\s*)[-*+]\s+/u);

  return match === null ? 0 : Math.floor(match[1].replace(/\t/gu, '  ').length / 2);
};

const resolveNoteTitle = (relativePath: string, frontmatter: ObsidianFrontmatter): string => {
  const title = frontmatter.title?.trim();

  if (title !== undefined && title.length > 0) {
    return title;
  }

  return basename(relativePath, extname(relativePath));
};

const DAILY_NOTE_PATH_PATTERN = /(?:^|\/)(\d{4})-(\d{2})-(\d{2})\.md$/u;

export const isObsidianDailyNotePath = (relativePath: string): boolean =>
  DAILY_NOTE_PATH_PATTERN.test(relativePath);

// Whether occurredAt derives from a stable content-based source (daily-note
// filename date or frontmatter created) rather than volatile file stat times.
export const hasStableObsidianOccurredAt = (note: {
  readonly sourcePath: string;
  readonly frontmatter: { readonly created?: Date };
}): boolean =>
  isObsidianDailyNotePath(note.sourcePath) || note.frontmatter.created !== undefined;

const resolveOccurredAt = (input: {
  readonly relativePath: string;
  readonly frontmatter: ObsidianFrontmatter;
  readonly stat: { readonly ctimeMs: number; readonly mtimeMs: number };
  readonly localTimezone: string;
}): Date | null => {
  const dailyNoteDate = input.relativePath.match(DAILY_NOTE_PATH_PATTERN);

  if (dailyNoteDate !== null) {
    return zonedDateStartToUtc({
      year: Number(dailyNoteDate[1]),
      month: Number(dailyNoteDate[2]),
      day: Number(dailyNoteDate[3]),
      timeZone: input.localTimezone,
    });
  }

  return (
    input.frontmatter.created ??
    (Number.isFinite(input.stat.ctimeMs) ? new Date(input.stat.ctimeMs) : null) ??
    (Number.isFinite(input.stat.mtimeMs) ? new Date(input.stat.mtimeMs) : null)
  );
};

const zonedDateStartToUtc = (input: {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly timeZone: string;
}): Date => {
  const wallClockUtcMs = Date.UTC(input.year, input.month - 1, input.day);
  const firstOffsetMs = getTimeZoneOffsetMs({
    date: new Date(wallClockUtcMs),
    timeZone: input.timeZone,
  });
  const firstCandidate = new Date(wallClockUtcMs - firstOffsetMs);
  const correctedOffsetMs = getTimeZoneOffsetMs({
    date: firstCandidate,
    timeZone: input.timeZone,
  });

  return new Date(wallClockUtcMs - correctedOffsetMs);
};

const getTimeZoneOffsetMs = (input: { readonly date: Date; readonly timeZone: string }): number => {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: input.timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const partByType = formatter
    .formatToParts(input.date)
    .filter((part) => part.type !== 'literal')
    .reduce<Readonly<Partial<Record<string, string>>>>(
      (accumulator, part) => ({
        ...accumulator,
        [part.type]: part.value,
      }),
      {}
    );
  const zonedUtcMs = Date.UTC(
    readDateTimePart(partByType, 'year'),
    readDateTimePart(partByType, 'month') - 1,
    readDateTimePart(partByType, 'day'),
    readDateTimePart(partByType, 'hour'),
    readDateTimePart(partByType, 'minute'),
    readDateTimePart(partByType, 'second')
  );

  return zonedUtcMs - input.date.getTime();
};

const readDateTimePart = (
  partByType: Readonly<Partial<Record<string, string>>>,
  partKey: string
): number => {
  const rawValue = partByType[partKey];
  const value = rawValue === undefined ? NaN : Number(rawValue);

  if (!Number.isInteger(value)) {
    throw new Error(`Unable to resolve date/time part "${partKey}" from Intl formatter.`);
  }

  return value;
};

const readOptionalString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value : undefined;

const readStringList = (value: unknown): readonly string[] => {
  if (typeof value === 'string') {
    return value
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }

  if (Array.isArray(value)) {
    return value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }

  return [];
};

const readOptionalDate = (value: unknown): Date | undefined => {
  if (value instanceof Date && !Number.isNaN(value.valueOf())) {
    return value;
  }

  if (typeof value === 'string' || typeof value === 'number') {
    const date = new Date(value);

    return Number.isNaN(date.valueOf()) ? undefined : date;
  }

  return undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
