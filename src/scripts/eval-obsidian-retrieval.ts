import { PrismaClient } from '@prisma/client';
import { performance } from 'node:perf_hooks';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { parseCliArgs, readNumberArg, readStringArg } from '../ingestion/core/cli';
import { normalizeQueryInstruction } from '../ingestion/vectorization';
import { createExomemQueryServices } from '../query';
import type {
  ExomemFilter,
  GetResponse,
  RecordPassageHit,
  SearchMode,
  SearchResponse,
} from '../query/types';

interface ObsidianEvalQueryFile {
  readonly version: number;
  readonly generatedAt?: string;
  readonly notes?: string;
  readonly searchQueries: readonly ObsidianSearchEvalQuery[];
  readonly lookupChecks: readonly ObsidianLookupCheck[];
  readonly renderChecks: readonly ObsidianRenderCheck[];
}

interface ObsidianSearchEvalQuery {
  readonly id: string;
  readonly category: string;
  readonly text: string;
  readonly queryInstruction?: string;
  readonly mode?: SearchMode;
  readonly filter?: ExomemFilter;
  readonly expectedExternalIds: readonly string[];
  readonly notes?: string;
}

interface ObsidianLookupCheck {
  readonly id: string;
  readonly sourceKey: string;
  readonly recordTypeKey: string;
  readonly externalId: string;
  readonly expectExternalId: string;
  readonly notes?: string;
}

interface ObsidianRenderCheck {
  readonly id: string;
  readonly sourceKey: string;
  readonly recordTypeKey: string;
  readonly externalId: string;
  readonly textView?: 'canonical' | 'rendered' | 'agent';
  readonly mustContainLines: readonly string[];
  readonly notes?: string;
}

interface SearchOutcome {
  readonly queryId: string;
  readonly category: string;
  readonly mode: SearchMode | 'default';
  readonly expectedExternalIds: readonly string[];
  readonly firstRelevantRank: number | null;
  readonly hitAt1: boolean;
  readonly hitAt3: boolean;
  readonly hitAt10: boolean;
  readonly top1Similarity: number | null;
  readonly negativeFalsePositive: boolean | null;
  readonly durationMs: number;
  readonly error?: string;
  readonly topResultsPreview: readonly {
    readonly rank: number;
    readonly recordTypeKey: string;
    readonly externalId: string | null;
    readonly pageExternalId: string | null;
    readonly title: string | null;
    readonly semantic: number | null;
    readonly lexical: number | null;
    readonly hybrid: number | null;
  }[];
}

interface CheckOutcome {
  readonly checkId: string;
  readonly passed: boolean;
  readonly detail: string;
  readonly durationMs: number;
}

interface CategoryMetrics {
  readonly category: string;
  readonly queryCount: number;
  readonly hitAt1: number;
  readonly hitAt3: number;
  readonly hitAt10: number;
  readonly mrrAt10: number;
  readonly errorCount: number;
}

const REPO_ROOT = resolve(__dirname, '..', '..');
const DEFAULT_LOCAL_QUERY_FILE_PATH = resolve(
  REPO_ROOT,
  'local',
  'eval',
  'obsidian-retrieval-eval-queries.json',
);
const DEFAULT_EXAMPLE_QUERY_FILE_PATH = resolve(
  __dirname,
  'obsidian-retrieval-eval-queries.example.json',
);
const DEFAULT_REPORT_PATH = resolve(
  REPO_ROOT,
  'local',
  'eval',
  'obsidian-retrieval-eval-report.json',
);
const DEFAULT_TOP_K = 10;
// Coarse sanity signal calibrated to harrier-oss-v1-0.6b score ranges
// (observed: unrelated-query top-1 cosine ~0.50-0.55). Positive and negative
// distributions overlap, so treat this as a smoke alarm, not a hard gate.
const NEGATIVE_SIMILARITY_THRESHOLD = 0.55;

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    process.stdout.write(
      [
        'Usage: pnpm ts:run src/scripts/eval-obsidian-retrieval.ts',
        '  [--queries-file=<path>] [--report-file=<path>] [--top-k=<n>]',
        '  [--mode=semantic|lexical|hybrid]  (override mode for all search queries)',
        '  [--category=<key>]                (run only one search category)',
        '',
        `Default queries file: ${DEFAULT_LOCAL_QUERY_FILE_PATH}`,
        `  (falls back to ${DEFAULT_EXAMPLE_QUERY_FILE_PATH})`,
        `Default report file: ${DEFAULT_REPORT_PATH}`,
        '',
      ].join('\n'),
    );
    return;
  }

  const explicitQueriesFile = readStringArg(args, 'queries-file');
  const queriesFilePath = resolve(
    process.cwd(),
    explicitQueriesFile ??
      (existsSync(DEFAULT_LOCAL_QUERY_FILE_PATH)
        ? DEFAULT_LOCAL_QUERY_FILE_PATH
        : DEFAULT_EXAMPLE_QUERY_FILE_PATH),
  );
  const reportPath = resolve(
    process.cwd(),
    readStringArg(args, 'report-file') ?? DEFAULT_REPORT_PATH,
  );
  const topK = readNumberArg(args, 'top-k') ?? DEFAULT_TOP_K;
  const modeOverride = parseOptionalSearchMode(readStringArg(args, 'mode'));
  const categoryFilter = readStringArg(args, 'category');

  if (!Number.isInteger(topK) || topK < 10) {
    throw new Error('--top-k must be an integer >= 10 (metrics use ranks up to 10).');
  }

  const queryFile = loadQueryFile(queriesFilePath);
  const searchQueries = queryFile.searchQueries.filter(
    (query) => categoryFilter === undefined || query.category === categoryFilter,
  );
  const prisma = new PrismaClient();

  try {
    const services = createExomemQueryServices({
      prisma,
      serverVersion: '0.1.0',
    });

    const searchOutcomes = await searchQueries.reduce<Promise<readonly SearchOutcome[]>>(
      async (promise, query) => {
        const accumulated = await promise;
        const outcome = await runSearchQuery({
          prisma,
          search: services.search,
          query,
          topK,
          modeOverride,
        });
        process.stdout.write(formatSearchOutcomeLine(outcome));

        return [...accumulated, outcome];
      },
      Promise.resolve([]),
    );
    const lookupOutcomes = await queryFile.lookupChecks.reduce<
      Promise<readonly CheckOutcome[]>
    >(
      async (promise, check) => {
        const accumulated = await promise;
        const outcome = await runLookupCheck({ get: services.get, check });
        process.stdout.write(formatCheckOutcomeLine('lookup', outcome));

        return [...accumulated, outcome];
      },
      Promise.resolve([]),
    );
    const renderOutcomes = await queryFile.renderChecks.reduce<
      Promise<readonly CheckOutcome[]>
    >(
      async (promise, check) => {
        const accumulated = await promise;
        const outcome = await runRenderCheck({ get: services.get, check });
        process.stdout.write(formatCheckOutcomeLine('render', outcome));

        return [...accumulated, outcome];
      },
      Promise.resolve([]),
    );

    const categories = computeCategoryMetrics(searchOutcomes);
    const positives = searchOutcomes.filter(
      (outcome) => outcome.expectedExternalIds.length > 0,
    );
    const negatives = searchOutcomes.filter(
      (outcome) => outcome.expectedExternalIds.length === 0,
    );
    const overall = computeMetricsRow('overall_positive', positives);
    const negativeFalsePositiveCount = negatives.filter(
      (outcome) => outcome.negativeFalsePositive === true,
    ).length;
    const report = {
      generatedAt: new Date().toISOString(),
      queryFile: {
        path: queriesFilePath,
        version: queryFile.version,
        generatedAt: queryFile.generatedAt,
      },
      settings: {
        topK,
        modeOverride: modeOverride ?? null,
        categoryFilter: categoryFilter ?? null,
        negativeSimilarityThreshold: NEGATIVE_SIMILARITY_THRESHOLD,
        embeddingModel: process.env.EMBEDDING_MODEL_NAME ?? '(default)',
      },
      summary: {
        overall,
        negativeQueryCount: negatives.length,
        negativeFalsePositiveCount,
        lookupPassCount: lookupOutcomes.filter((outcome) => outcome.passed).length,
        lookupTotalCount: lookupOutcomes.length,
        renderPassCount: renderOutcomes.filter((outcome) => outcome.passed).length,
        renderTotalCount: renderOutcomes.length,
      },
      categories,
      searchOutcomes,
      lookupOutcomes,
      renderOutcomes,
    };

    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    process.stdout.write(`\n${formatSummary(report.summary, categories)}\n`);
    process.stdout.write(`Report written to ${reportPath}\n`);
  } finally {
    await prisma.$disconnect();
  }
};

const runSearchQuery = async (input: {
  readonly prisma: PrismaClient;
  readonly search: (request: {
    readonly query: string;
    readonly queryInstruction?: string;
    readonly mode?: SearchMode;
    readonly filter?: ExomemFilter;
    readonly topK?: number;
  }) => Promise<SearchResponse>;
  readonly query: ObsidianSearchEvalQuery;
  readonly topK: number;
  readonly modeOverride: SearchMode | undefined;
}): Promise<SearchOutcome> => {
  const mode = input.modeOverride ?? input.query.mode;
  const startedAtMs = performance.now();

  try {
    const response = await input.search({
      query: input.query.text,
      queryInstruction: normalizeQueryInstruction(input.query.queryInstruction),
      mode,
      filter: input.query.filter,
      topK: input.topK,
    });
    const durationMs = performance.now() - startedAtMs;
    const pageExternalIdByRecordId = await fetchBlockPageExternalIds(
      input.prisma,
      response.hits,
    );
    const rankedExternalIds = response.hits.map((hit, index) => ({
      rank: index + 1,
      hit,
      externalId: normalizeComparableId(hit.record.externalRef?.externalId),
      pageExternalId: normalizeComparableId(pageExternalIdByRecordId[hit.record.id]),
    }));
    const expected = new Set(
      input.query.expectedExternalIds.map((id) => id.normalize('NFC')),
    );
    const relevantRanks = rankedExternalIds
      .filter(
        (entry) =>
          (entry.externalId !== null && expected.has(entry.externalId)) ||
          (entry.pageExternalId !== null && expected.has(entry.pageExternalId)),
      )
      .map((entry) => entry.rank);
    const firstRelevantRank =
      relevantRanks.length === 0 ? null : Math.min(...relevantRanks);
    const top1SemanticScore = response.hits.length === 0
      ? null
      : response.hits[0].score?.semantic ?? null;
    const top1Similarity = toCosineSimilarity(top1SemanticScore);
    const isNegative = input.query.expectedExternalIds.length === 0;

    return {
      queryId: input.query.id,
      category: input.query.category,
      mode: mode ?? 'default',
      expectedExternalIds: input.query.expectedExternalIds,
      firstRelevantRank,
      hitAt1: firstRelevantRank !== null && firstRelevantRank <= 1,
      hitAt3: firstRelevantRank !== null && firstRelevantRank <= 3,
      hitAt10: firstRelevantRank !== null && firstRelevantRank <= 10,
      top1Similarity,
      negativeFalsePositive: isNegative
        ? top1Similarity !== null && top1Similarity >= NEGATIVE_SIMILARITY_THRESHOLD
        : null,
      durationMs,
      topResultsPreview: rankedExternalIds.slice(0, 5).map((entry) => ({
        rank: entry.rank,
        recordTypeKey: entry.hit.record.recordTypeKey,
        externalId: entry.externalId,
        pageExternalId: entry.pageExternalId,
        title: entry.hit.record.title ?? null,
        semantic: entry.hit.score?.semantic ?? null,
        lexical: entry.hit.score?.lexical ?? null,
        hybrid: entry.hit.score?.hybrid ?? null,
      })),
    };
  } catch (error) {
    return {
      queryId: input.query.id,
      category: input.query.category,
      mode: mode ?? 'default',
      expectedExternalIds: input.query.expectedExternalIds,
      firstRelevantRank: null,
      hitAt1: false,
      hitAt3: false,
      hitAt10: false,
      top1Similarity: null,
      negativeFalsePositive: null,
      durationMs: performance.now() - startedAtMs,
      error: error instanceof Error ? error.message : String(error),
      topResultsPreview: [],
    };
  }
};

const fetchBlockPageExternalIds = async (
  prisma: PrismaClient,
  hits: readonly RecordPassageHit[],
): Promise<Readonly<Record<string, string | undefined>>> => {
  const blockRecordIds = hits
    .filter((hit) => hit.record.recordTypeKey === 'note_block')
    .map((hit) => hit.record.id);

  if (blockRecordIds.length === 0) {
    return {};
  }

  const rows = await prisma.record.findMany({
    where: {
      id: { in: blockRecordIds },
    },
    select: {
      id: true,
      metadata: true,
    },
  });

  return rows.reduce<Readonly<Record<string, string | undefined>>>(
    (accumulator, row) => {
      const metadata = row.metadata as { readonly page_external_id?: unknown } | null;
      const pageExternalId = metadata?.page_external_id;

      return typeof pageExternalId === 'string'
        ? { ...accumulator, [row.id]: pageExternalId }
        : accumulator;
    },
    {},
  );
};

const runLookupCheck = async (input: {
  readonly get: (request: {
    readonly target: {
      readonly ref: {
        readonly sourceKey: string;
        readonly recordTypeKey: string;
        readonly externalId: string;
      };
    };
    readonly format: 'json';
  }) => Promise<GetResponse>;
  readonly check: ObsidianLookupCheck;
}): Promise<CheckOutcome> => {
  const startedAtMs = performance.now();

  try {
    const response = await input.get({
      target: {
        ref: {
          sourceKey: input.check.sourceKey,
          recordTypeKey: input.check.recordTypeKey,
          externalId: input.check.externalId,
        },
      },
      format: 'json',
    });
    const resolvedExternalId = response.record.externalRef?.externalId;
    const passed =
      normalizeComparableId(resolvedExternalId) ===
      input.check.expectExternalId.normalize('NFC');

    return {
      checkId: input.check.id,
      passed,
      detail: passed
        ? `resolved "${input.check.externalId}" -> "${resolvedExternalId ?? '(none)'}"`
        : `expected "${input.check.expectExternalId}", got "${resolvedExternalId ?? '(none)'}"`,
      durationMs: performance.now() - startedAtMs,
    };
  } catch (error) {
    return {
      checkId: input.check.id,
      passed: false,
      detail: `lookup "${input.check.externalId}" failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
      durationMs: performance.now() - startedAtMs,
    };
  }
};

const runRenderCheck = async (input: {
  readonly get: (request: {
    readonly target: {
      readonly ref: {
        readonly sourceKey: string;
        readonly recordTypeKey: string;
        readonly externalId: string;
      };
    };
    readonly textView: 'canonical' | 'rendered' | 'agent';
    readonly format: 'markdown';
    readonly maxChars: number;
  }) => Promise<GetResponse>;
  readonly check: ObsidianRenderCheck;
}): Promise<CheckOutcome> => {
  const startedAtMs = performance.now();

  try {
    const response = await input.get({
      target: {
        ref: {
          sourceKey: input.check.sourceKey,
          recordTypeKey: input.check.recordTypeKey,
          externalId: input.check.externalId,
        },
      },
      textView: input.check.textView ?? 'rendered',
      format: 'markdown',
      maxChars: 100_000,
    });
    const text = response.text ?? '';
    const missingLines = input.check.mustContainLines.filter(
      (line) => !text.includes(line),
    );
    const passed = missingLines.length === 0;

    return {
      checkId: input.check.id,
      passed,
      detail: passed
        ? `all ${String(input.check.mustContainLines.length)} expected lines present`
        : `missing ${String(missingLines.length)} line(s), first: ${JSON.stringify(missingLines[0])}`,
      durationMs: performance.now() - startedAtMs,
    };
  } catch (error) {
    return {
      checkId: input.check.id,
      passed: false,
      detail: `render read "${input.check.externalId}" failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
      durationMs: performance.now() - startedAtMs,
    };
  }
};

const computeCategoryMetrics = (
  outcomes: readonly SearchOutcome[],
): readonly CategoryMetrics[] => {
  const categories = Array.from(
    new Set(outcomes.map((outcome) => outcome.category)),
  ).sort((left, right) => left.localeCompare(right));

  return categories.map((category) =>
    computeMetricsRow(
      category,
      outcomes.filter(
        (outcome) =>
          outcome.category === category && outcome.expectedExternalIds.length > 0,
      ),
    ),
  );
};

const computeMetricsRow = (
  category: string,
  outcomes: readonly SearchOutcome[],
): CategoryMetrics => ({
  category,
  queryCount: outcomes.length,
  hitAt1: outcomes.filter((outcome) => outcome.hitAt1).length,
  hitAt3: outcomes.filter((outcome) => outcome.hitAt3).length,
  hitAt10: outcomes.filter((outcome) => outcome.hitAt10).length,
  mrrAt10:
    outcomes.length === 0
      ? 0
      : outcomes.reduce(
          (sum, outcome) =>
            sum +
            (outcome.firstRelevantRank === null || outcome.firstRelevantRank > 10
              ? 0
              : 1 / outcome.firstRelevantRank),
          0,
        ) / outcomes.length,
  errorCount: outcomes.filter((outcome) => outcome.error !== undefined).length,
});

const formatSearchOutcomeLine = (outcome: SearchOutcome): string => {
  const rankLabel =
    outcome.error !== undefined
      ? `ERROR ${outcome.error}`
      : outcome.expectedExternalIds.length === 0
        ? outcome.negativeFalsePositive === true
          ? 'NEGATIVE false-positive'
          : 'negative ok'
        : outcome.firstRelevantRank === null
          ? 'MISS'
          : `rank ${String(outcome.firstRelevantRank)}`;

  return `[search] ${outcome.category.padEnd(14)} ${outcome.queryId.padEnd(28)} ${rankLabel}\n`;
};

const formatCheckOutcomeLine = (kind: string, outcome: CheckOutcome): string =>
  `[${kind}] ${outcome.checkId.padEnd(28)} ${outcome.passed ? 'pass' : `FAIL ${outcome.detail}`}\n`;

const formatSummary = (
  summary: {
    readonly overall: CategoryMetrics;
    readonly negativeQueryCount: number;
    readonly negativeFalsePositiveCount: number;
    readonly lookupPassCount: number;
    readonly lookupTotalCount: number;
    readonly renderPassCount: number;
    readonly renderTotalCount: number;
  },
  categories: readonly CategoryMetrics[],
): string => {
  const lines = [
    'Category            n   hit@1  hit@3  hit@10  MRR@10  errors',
    ...categories.map((row) => formatMetricsLine(row)),
    formatMetricsLine(summary.overall),
    `negatives: ${String(summary.negativeQueryCount - summary.negativeFalsePositiveCount)}/${String(summary.negativeQueryCount)} clean`,
    `lookupChecks: ${String(summary.lookupPassCount)}/${String(summary.lookupTotalCount)} pass`,
    `renderChecks: ${String(summary.renderPassCount)}/${String(summary.renderTotalCount)} pass`,
  ];

  return lines.join('\n');
};

const formatMetricsLine = (row: CategoryMetrics): string =>
  [
    row.category.padEnd(18),
    String(row.queryCount).padStart(3),
    String(row.hitAt1).padStart(6),
    String(row.hitAt3).padStart(6),
    String(row.hitAt10).padStart(7),
    row.mrrAt10.toFixed(3).padStart(7),
    String(row.errorCount).padStart(7),
  ].join(' ');

const loadQueryFile = (path: string): ObsidianEvalQueryFile => {
  const raw = readFileSync(path, 'utf8');
  const parsed: unknown = JSON.parse(raw);

  if (!isRecord(parsed)) {
    throw new Error(`Query file ${path} must contain a JSON object.`);
  }

  const version = parsed.version;

  if (typeof version !== 'number') {
    throw new Error(`Query file ${path} must declare a numeric version.`);
  }

  return {
    version,
    generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : undefined,
    notes: typeof parsed.notes === 'string' ? parsed.notes : undefined,
    searchQueries: parseArraySection(parsed.searchQueries, parseSearchQuery, 'searchQueries'),
    lookupChecks: parseArraySection(parsed.lookupChecks, parseLookupCheck, 'lookupChecks'),
    renderChecks: parseArraySection(parsed.renderChecks, parseRenderCheck, 'renderChecks'),
  };
};

const parseArraySection = <T>(
  value: unknown,
  parseItem: (item: unknown, label: string) => T,
  label: string,
): readonly T[] => {
  if (value === undefined) {
    return [];
  }

  if (!Array.isArray(value)) {
    throw new Error(`Query file section "${label}" must be an array when present.`);
  }

  return value.map((item, index) => parseItem(item, `${label}[${String(index)}]`));
};

const parseSearchQuery = (value: unknown, label: string): ObsidianSearchEvalQuery => {
  if (!isRecord(value)) {
    throw new Error(`${label} must be an object.`);
  }

  const id = requireString(value.id, `${label}.id`);
  const category = requireString(value.category, `${label}.category`);
  const text = requireString(value.text, `${label}.text`);
  const expectedExternalIds = value.expectedExternalIds;

  if (
    !Array.isArray(expectedExternalIds) ||
    expectedExternalIds.some((item) => typeof item !== 'string')
  ) {
    throw new Error(`${label}.expectedExternalIds must be a string array.`);
  }

  return {
    id,
    category,
    text,
    queryInstruction:
      typeof value.queryInstruction === 'string' ? value.queryInstruction : undefined,
    mode: parseOptionalSearchMode(
      typeof value.mode === 'string' ? value.mode : undefined,
    ),
    filter: isRecord(value.filter) ? (value.filter as ExomemFilter) : undefined,
    expectedExternalIds: expectedExternalIds as readonly string[],
    notes: typeof value.notes === 'string' ? value.notes : undefined,
  };
};

const parseLookupCheck = (value: unknown, label: string): ObsidianLookupCheck => {
  if (!isRecord(value)) {
    throw new Error(`${label} must be an object.`);
  }

  return {
    id: requireString(value.id, `${label}.id`),
    sourceKey: requireString(value.sourceKey, `${label}.sourceKey`),
    recordTypeKey: requireString(value.recordTypeKey, `${label}.recordTypeKey`),
    externalId: requireString(value.externalId, `${label}.externalId`),
    expectExternalId: requireString(value.expectExternalId, `${label}.expectExternalId`),
    notes: typeof value.notes === 'string' ? value.notes : undefined,
  };
};

const parseRenderCheck = (value: unknown, label: string): ObsidianRenderCheck => {
  if (!isRecord(value)) {
    throw new Error(`${label} must be an object.`);
  }

  const mustContainLines = value.mustContainLines;

  if (
    !Array.isArray(mustContainLines) ||
    mustContainLines.length === 0 ||
    mustContainLines.some((item) => typeof item !== 'string')
  ) {
    throw new Error(`${label}.mustContainLines must be a non-empty string array.`);
  }

  const textView = value.textView;

  if (
    textView !== undefined &&
    textView !== 'canonical' &&
    textView !== 'rendered' &&
    textView !== 'agent'
  ) {
    throw new Error(`${label}.textView must be canonical|rendered|agent when present.`);
  }

  return {
    id: requireString(value.id, `${label}.id`),
    sourceKey: requireString(value.sourceKey, `${label}.sourceKey`),
    recordTypeKey: requireString(value.recordTypeKey, `${label}.recordTypeKey`),
    externalId: requireString(value.externalId, `${label}.externalId`),
    textView,
    mustContainLines: mustContainLines as readonly string[],
    notes: typeof value.notes === 'string' ? value.notes : undefined,
  };
};

// External ids derived from file paths are stored in the filesystem's Unicode
// form (NFD on macOS) while the query file is authored in NFC.
const normalizeComparableId = (value: string | null | undefined): string | null =>
  value === null || value === undefined ? null : value.normalize('NFC');

// The search service reports semantic score as 1/(1+cosineDistance); invert it
// so the negative-control threshold operates on true cosine similarity.
const toCosineSimilarity = (semanticScore: number | null): number | null =>
  semanticScore === null || semanticScore <= 0 ? null : 2 - 1 / semanticScore;

const parseOptionalSearchMode = (value: string | undefined): SearchMode | undefined => {
  if (value === undefined) {
    return undefined;
  }

  if (value === 'semantic' || value === 'lexical' || value === 'hybrid') {
    return value;
  }

  throw new Error(`Invalid search mode "${value}". Expected semantic|lexical|hybrid.`);
};

const requireString = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string.`);
  }

  return value;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

void main();
