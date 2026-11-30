import { PrismaClient } from '@prisma/client';

import { defaultEmbeddingModelName } from '../config/shared-parameters';
import {
  createVectorizationFromConfig,
  EmbeddingBackendType,
  DEFAULT_EMBEDDING_POLICY,
  VectorizationService,
} from '../ingestion/vectorization';
import { resolveEmbeddingDimensions } from '../ingestion/vectorization/model-dimensions';
import { toHalfvecLiteral } from '../retrieval';

import { decodeOffsetCursor, encodeOffsetCursor } from './cursor';
import {
  compileExomemFilterSql,
  resolveRelationRefsInFilter,
} from './filter-compiler';
import {
  fetchLexicalCandidates,
  LEXICAL_PIN_THRESHOLD,
  LexicalSearchRow,
} from './lexical-search';
import { encodePassageRef } from './passage-ref';
import { buildPassagePreview } from './passage-preview';
import { formatRecordResourceUri } from './resource-uri';
import { semanticScoreFromCosineDistance } from './score-semantics';
import {
  ACTIVE_SQL_VIEW_NAMES,
  qualifyActiveView,
} from './soft-delete';
import { toRecordSummary } from './summary';
import {
  Passage,
  RecordPassageHit,
  SearchMode,
  SearchRequest,
  SearchResponse,
  SearchScore,
} from './types';
import { resolveSearchChunkTypes } from './view-registry';

export const DEFAULT_SEARCH_MODE: SearchMode = 'hybrid';

interface SearchRow {
  readonly textChunkId: string;
  readonly chunkTypeKey: string;
  readonly profileKey: string;
  readonly chunkIndex: number;
  readonly chunkText: string;
  readonly tokenCount: number | null;
  readonly charStart: number | null;
  readonly charEnd: number | null;
  readonly startMs: bigint | null;
  readonly endMs: bigint | null;
  readonly windowGroupKey: string | null;
  readonly windowGroupOrder: number | null;
  readonly distance: number;
  readonly recordVersionId: string;
  readonly recordVersion: number;
  readonly recordId: string;
  readonly sourceKey: string;
  readonly collectionId: string | null;
  readonly recordTypeKey: string;
  readonly modality: string;
  readonly occurredAt: Date | null;
  readonly externalId: string | null;
  readonly title: string | null;
  readonly authorPersonId: string | null;
  readonly authorDisplayName: string | null;
}

interface ParticipantRow {
  readonly recordId: string;
  readonly personId: string;
  readonly roleKey: string;
  readonly displayName: string | null;
}

interface CandidateScores {
  readonly semantic?: number;
  readonly lexical?: number;
  readonly hybrid?: number;
  readonly matchKind?: string;
  readonly pinned?: boolean;
}

interface RankedCandidate extends Omit<SearchRow, 'distance'> {
  readonly distance?: number;
  readonly rank: number;
  readonly scores: CandidateScores;
  readonly matchKind?: string;
  readonly windowKey?: string;
}

interface PassageBuilder {
  readonly recordId: string;
  readonly recordVersionId: string;
  readonly recordVersion: number;
  readonly sourceKey: string;
  readonly collectionId: string | null;
  readonly recordTypeKey: string;
  readonly modality: string;
  readonly occurredAt: Date | null;
  readonly externalId: string | null;
  readonly title: string | null;
  readonly authorPersonId: string | null;
  readonly authorDisplayName: string | null;
  readonly windowKey?: string;
  readonly anchor: RankedCandidate;
  readonly anchorRank: number;
  readonly bestScores: CandidateScores;
  readonly candidates: readonly RankedCandidate[];
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: bigint;
  readonly endMs?: bigint;
  readonly minChunkIndex: number;
  readonly maxChunkIndex: number;
}

interface PassageSelection {
  readonly recordId: string;
  readonly recordVersionId: string;
  readonly recordVersion: number;
  readonly anchorRank: number;
  readonly scores: CandidateScores;
  readonly record: RecordPassageHit['record'];
  readonly passage: Passage;
  readonly appearance: {
    readonly startMs?: bigint;
    readonly charStart?: number;
    readonly chunkIndex: number;
  };
  readonly resourceVersion: number;
  readonly internals?: {
    readonly anchorChunk: {
      readonly textChunkId: string;
      readonly chunkTypeKey: string;
      readonly profileKey: string;
      readonly chunkIndex: number;
      readonly windowKey?: string;
    };
    readonly mergedChunkIds: readonly string[];
  };
}

export interface SearchServiceConfig {
  readonly prisma: PrismaClient;
  readonly vectorizationService: VectorizationService;
  readonly candidateLimitMultiplier?: number;
}

const MAX_TOP_K = 100;
const LOOKBACK_MAX = 80;
const PASSAGE_TEXT_MAX_CHARS = 360;
const CONTENT_MERGE_OVERLAP_MIN = 20;
const CONTENT_MERGE_OVERLAP_FALLBACK = 8;

export const createSearchService = (
  config: SearchServiceConfig,
): ((request: SearchRequest) => Promise<SearchResponse>) => {
  return async (request: SearchRequest): Promise<SearchResponse> => {
    const mode = request.mode ?? DEFAULT_SEARCH_MODE;

    if (
      request.queryInstruction !== undefined &&
      request.queryInstruction.trim().length === 0
    ) {
      throw new Error('queryInstruction must be non-empty when provided.');
    }

    const includeInternals = request.includeInternals ?? false;
    const topK = normalizeTopK({
      topK: request.topK,
      includeHighlights: request.includeHighlights ?? false,
      includeFacets: request.includeFacets ?? false,
      includeInternals,
    });
    const offset = decodeOffsetCursor(request.cursor);
    const lookback = resolveAnchorLookback(topK);
    const fetchOffset = Math.max(0, offset - lookback);
    const textView = request.textView ?? 'rendered';
    const requestedChunkTypes = includeInternals
      ? normalizeStringList(request.chunkTypeKeys)
      : undefined;
    const profileKey = includeInternals ? normalizeString(request.profileKey) : undefined;
    const resolvedFilter = await resolveRelationRefsInFilter(config.prisma, request.filter);
    const defaultChunkTypes = resolveSearchChunkTypes({
      textView,
      filter: resolvedFilter,
      requestedChunkTypeKeys: requestedChunkTypes,
    });
    const compiledFilter = compileExomemFilterSql({
      filter: resolvedFilter,
      aliases: {
        recordAlias: 'r',
        versionAlias: 'rv',
        sourceAlias: 's',
        collectionAlias: 'c',
      },
    });
    const includeSemantic = mode !== 'lexical';
    const includeLexical = mode !== 'semantic';
    // Fused modes rank over absolute candidate lists, so they fetch from
    // offset 0 and page on the fused ranking; pure semantic keeps the
    // offset-windowed fetch.
    const semanticFetchOffset = mode === 'semantic' ? fetchOffset : 0;
    const fetchLimit = resolveCandidateFetchLimit({
      topK,
      offset,
      fetchOffset: semanticFetchOffset,
      includeHighlights: request.includeHighlights ?? false,
      includeFacets: request.includeFacets ?? false,
      multiplier: config.candidateLimitMultiplier,
    });

    const [semanticRows, lexicalRows] = await Promise.all([
      includeSemantic
        ? fetchSemanticSearchRows({
            prisma: config.prisma,
            vectorizationService: config.vectorizationService,
            query: request.query,
            queryInstruction: request.queryInstruction,
            compiledFilter,
            chunkTypeKeys: defaultChunkTypes,
            profileKey,
            fetchLimit,
            fetchOffset: semanticFetchOffset,
          })
        : Promise.resolve([] as readonly SearchRow[]),
      includeLexical
        ? fetchLexicalCandidates({
            prisma: config.prisma,
            query: request.query,
            compiledFilter,
            chunkTypeKeys: defaultChunkTypes,
            profileKey,
            fetchLimit,
          })
        : Promise.resolve([] as readonly LexicalSearchRow[]),
    ]);
    const semanticRanked = semanticRows.map<RankedCandidate>((row, index) => ({
      ...row,
      rank: semanticFetchOffset + index + 1,
      scores: {
        semantic: semanticScoreFromCosineDistance(row.distance),
      },
      windowKey: resolveWindowKey(row),
    }));
    const rankedCandidates =
      mode === 'semantic'
        ? semanticRanked
        : mode === 'lexical'
          ? rankLexicalCandidates(lexicalRows)
          : fuseHybridCandidates({
              semantic: semanticRanked,
              lexical: lexicalRows,
            });
    const fetchedRowCount = Math.max(semanticRows.length, lexicalRows.length);
    const mergedPassages = mergeRankedCandidates(rankedCandidates, {
      query: request.query,
      includeHighlights: request.includeHighlights ?? false,
    });
    const visiblePassages = mergedPassages.filter((passage) => passage.anchorRank > offset);
    const pagePassages = visiblePassages.slice(0, topK);
    const recordIds = Array.from(
      new Set(pagePassages.map((passage) => passage.recordId)),
    );
    const participantPreviewByRecordId = await fetchParticipantPreviewByRecordId(
      config.prisma,
      recordIds,
    );
    const hits = buildRecordHits({
      passages: pagePassages,
      participantPreviewByRecordId,
      includeInternals,
      selectedChunkTypes: defaultChunkTypes,
      selectedProfileKey: profileKey,
    });
    const hasMorePassages =
      visiblePassages.length > topK || fetchedRowCount >= fetchLimit;
    const nextOffset = resolveNextOffset({
      offset,
      fetchOffset: semanticFetchOffset,
      fetchedRowCount: rankedCandidates.length,
      pagePassages,
      hasMorePassages,
    });

    return {
      hits,
      facets: request.includeFacets ? buildFacets(hits) : undefined,
      nextCursor: encodeOffsetCursor(nextOffset),
    };
  };
};

export const createSearchVectorizationServiceFromEnv = (): VectorizationService => {
  const backendType = parseBackendType(
    process.env.EMBEDDING_BACKEND_TYPE ?? 'openai_compatible',
  );
  const modelKey = process.env.EMBEDDING_MODEL_NAME ?? defaultEmbeddingModelName(backendType);
  const dimensions = resolveEmbeddingDimensions({
    embeddingBackendType: backendType,
    embeddingModelName: modelKey,
    embeddingDimensionsOverride: parseOptionalInteger(process.env.EMBEDDING_DIMENSIONS),
  });
  const endpoint =
    process.env.EXTERNAL_EMBEDDINGS_ENDPOINT ??
    process.env.EXOMEM_EMBEDDINGS_ENDPOINT ??
    'http://127.0.0.1:8000/v1/embeddings';
  const factory = createVectorizationFromConfig({
    backendType,
    modelKey,
    dimensions,
    endpoint: backendType === 'openai_compatible' ? endpoint : undefined,
    apiKey: process.env.OPENAI_API_KEY,
    organization: process.env.OPENAI_ORG_ID,
    ...DEFAULT_EMBEDDING_POLICY,
    batchSize: parseOptionalInteger(process.env.EMBEDDING_BATCH_SIZE) ?? 4,
    concurrency: 1,
    networkFailureMode: 'fail-fast',
  });

  return factory.service;
};

const fetchSemanticSearchRows = async (input: {
  readonly prisma: PrismaClient;
  readonly vectorizationService: VectorizationService;
  readonly query: string;
  readonly queryInstruction: string | undefined;
  readonly compiledFilter: {
    readonly whereConditions: readonly string[];
    readonly params: readonly unknown[];
  };
  readonly chunkTypeKeys: readonly string[] | undefined;
  readonly profileKey: string | undefined;
  readonly fetchLimit: number;
  readonly fetchOffset: number;
}): Promise<readonly SearchRow[]> => {
  const vectorizationResult = await input.vectorizationService.vectorize({
    inputKind: 'query',
    texts: [input.query],
    queryInstruction: input.queryInstruction,
  });
  const vectorLiteral = toHalfvecLiteral(vectorizationResult.vectors[0]);
  const staticWhere = [
    'ce.model_key = $2::text',
    'ce.dimensions = $3::int',
    'r.current_version_id = rv.id',
    'COALESCE(tc.is_boilerplate, false) = false',
  ];
  const dynamicState: {
    readonly params: readonly unknown[];
    readonly where: readonly string[];
  } = {
    params: [vectorLiteral, vectorizationResult.modelKey, vectorizationResult.dimensions],
    where: [
      ...staticWhere,
      ...input.compiledFilter.whereConditions.map((condition) =>
        shiftSqlPlaceholders(condition, 3),
      ),
    ],
  };
  const withFilterParams = {
    params: [...dynamicState.params, ...input.compiledFilter.params],
    where: dynamicState.where,
  };
  const withChunkTypes =
    input.chunkTypeKeys === undefined
      ? withFilterParams
      : addConditionWithParam(
          withFilterParams,
          input.chunkTypeKeys,
          (placeholder) => `tc.chunk_type_key = ANY(${placeholder}::text[])`,
        );
  const withProfile =
    input.profileKey === undefined
      ? withChunkTypes
      : addConditionWithParam(
          withChunkTypes,
          input.profileKey,
          (placeholder) => `tc.profile_key = ${placeholder}::text`,
        );
  const withLimit = addParam(withProfile, input.fetchLimit);
  const withOffset = addParam(withLimit.state, input.fetchOffset);

  return input.prisma.$queryRawUnsafe<readonly SearchRow[]>(
    `
      SELECT
        tc.id::text AS "textChunkId",
        tc.chunk_type_key::text AS "chunkTypeKey",
        tc.profile_key::text AS "profileKey",
        tc.chunk_index AS "chunkIndex",
        tc.text::text AS "chunkText",
        tc.token_count AS "tokenCount",
        tc.char_start AS "charStart",
        tc.char_end AS "charEnd",
        tc.start_ms AS "startMs",
        tc.end_ms AS "endMs",
        tc.window_group_key::text AS "windowGroupKey",
        tc.window_group_order AS "windowGroupOrder",
        (ce.embedding::halfvec(${vectorizationResult.dimensions}) <=> ($1::text)::halfvec(${vectorizationResult.dimensions}))::double precision AS "distance",
        rv.id::text AS "recordVersionId",
        rv.version AS "recordVersion",
        r.id::text AS "recordId",
        s.key::text AS "sourceKey",
        r.collection_id::text AS "collectionId",
        r.record_type_key::text AS "recordTypeKey",
        r.modality::text AS "modality",
        r.occurred_at AS "occurredAt",
        r.external_id::text AS "externalId",
        rv.title::text AS "title",
        ap.id::text AS "authorPersonId",
        ap.display_name::text AS "authorDisplayName"
      FROM chunk_embeddings ce
      JOIN text_chunks tc
        ON tc.id = ce.text_chunk_id
      JOIN record_versions rv
        ON rv.id = tc.record_version_id
      JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'r')}
        ON r.id = rv.record_id
      JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 's')}
        ON s.id = r.source_id
      LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.collection, 'c')}
        ON c.id = r.collection_id
      LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.person, 'ap')}
        ON ap.id = r.author_person_id
      WHERE ${withOffset.state.where.join('\n          AND ')}
      ORDER BY "distance", tc.id
      LIMIT ${withLimit.placeholder}::int
      OFFSET ${withOffset.placeholder}::int
    `,
    ...withOffset.state.params,
  );
};

const rankLexicalCandidates = (
  rows: readonly LexicalSearchRow[],
): readonly RankedCandidate[] =>
  rows.map<RankedCandidate>((row, index) => ({
    ...row,
    rank: index + 1,
    scores: {
      lexical: row.lexicalScore,
      matchKind: row.matchKind,
    },
    matchKind: row.matchKind,
    windowKey: resolveWindowKey(row),
  }));

const RECIPROCAL_RANK_FUSION_K = 60;

// Reciprocal-rank fusion over the semantic and lexical lists. Exact lexical
// matches (title/alias/path/phrase tiers at or above LEXICAL_PIN_THRESHOLD)
// are pinned above fusion-ranked results so exact lookups stay boringly
// reliable regardless of embedding behavior.
const fuseHybridCandidates = (input: {
  readonly semantic: readonly RankedCandidate[];
  readonly lexical: readonly LexicalSearchRow[];
}): readonly RankedCandidate[] => {
  const lexicalByChunkId = input.lexical.reduce<
    Readonly<Record<string, { readonly row: LexicalSearchRow; readonly rank: number } | undefined>>
  >(
    (accumulator, row, index) => ({
      ...accumulator,
      [row.textChunkId]: {
        row,
        rank: index + 1,
      },
    }),
    {},
  );
  const semanticChunkIds = new Set(
    input.semantic.map((candidate) => candidate.textChunkId),
  );
  const lexicalOnly = input.lexical.filter(
    (row) => !semanticChunkIds.has(row.textChunkId),
  );
  const fused = [
    ...input.semantic.map((candidate) => {
      const lexical = lexicalByChunkId[candidate.textChunkId];

      return buildFusionEntry({
        candidate,
        semanticRank: candidate.rank,
        lexical,
      });
    }),
    ...lexicalOnly.map((row) => {
      const lexical = lexicalByChunkId[row.textChunkId];

      return buildFusionEntry({
        candidate: rankLexicalCandidates([row])[0],
        semanticRank: undefined,
        lexical,
      });
    }),
  ];
  const ordered = fused
    .slice()
    .sort(
      (left, right) =>
        Number(right.pinned) - Number(left.pinned) ||
        (left.pinned
          ? (right.lexicalScore ?? 0) - (left.lexicalScore ?? 0) ||
            right.reciprocalRankScore - left.reciprocalRankScore
          : right.reciprocalRankScore - left.reciprocalRankScore) ||
        left.candidate.textChunkId.localeCompare(right.candidate.textChunkId),
    );

  // Pinned hits rank by lexical tier, not fusion, so a fusion-derived hybrid
  // value would contradict the ordering (a lexical-only pinned hit computes
  // to 0.5 while dual-leg hits below reach ~1.0). They report pinned=true and
  // no hybrid instead.
  return ordered.map<RankedCandidate>((entry, index) => ({
    ...entry.candidate,
    rank: index + 1,
    scores: {
      semantic: entry.candidate.scores.semantic,
      lexical: entry.lexicalScore,
      hybrid: entry.pinned
        ? undefined
        : (entry.reciprocalRankScore * (RECIPROCAL_RANK_FUSION_K + 1)) / 2,
      matchKind: entry.matchKind,
      pinned: entry.pinned ? true : undefined,
    },
    matchKind: entry.matchKind,
  }));
};

const buildFusionEntry = (input: {
  readonly candidate: RankedCandidate;
  readonly semanticRank: number | undefined;
  readonly lexical:
    | { readonly row: LexicalSearchRow; readonly rank: number }
    | undefined;
}): {
  readonly candidate: RankedCandidate;
  readonly reciprocalRankScore: number;
  readonly lexicalScore: number | undefined;
  readonly matchKind: string | undefined;
  readonly pinned: boolean;
} => {
  const semanticComponent =
    input.semanticRank === undefined
      ? 0
      : 1 / (RECIPROCAL_RANK_FUSION_K + input.semanticRank);
  const lexicalComponent =
    input.lexical === undefined
      ? 0
      : 1 / (RECIPROCAL_RANK_FUSION_K + input.lexical.rank);
  const lexicalScore = input.lexical?.row.lexicalScore;

  return {
    candidate: input.candidate,
    reciprocalRankScore: semanticComponent + lexicalComponent,
    lexicalScore,
    matchKind: input.lexical?.row.matchKind ?? input.candidate.matchKind,
    pinned: lexicalScore !== undefined && lexicalScore >= LEXICAL_PIN_THRESHOLD,
  };
};

const normalizeTopK = (input: {
  readonly topK: number | undefined;
  readonly includeHighlights: boolean;
  readonly includeFacets: boolean;
  readonly includeInternals: boolean;
}): number => {
  const resolved = input.topK ?? 20;

  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new Error('topK must be a positive integer.');
  }

  const heavyCap =
    input.includeHighlights && input.includeFacets
      ? 30
      : input.includeHighlights || input.includeFacets
        ? 50
        : input.includeInternals
          ? 60
          : MAX_TOP_K;

  return Math.min(MAX_TOP_K, heavyCap, resolved);
};

const resolveAnchorLookback = (topK: number): number =>
  Math.min(LOOKBACK_MAX, Math.max(20, topK * 2));

const resolveCandidateFetchLimit = (input: {
  readonly topK: number;
  readonly offset: number;
  readonly fetchOffset: number;
  readonly includeHighlights: boolean;
  readonly includeFacets: boolean;
  readonly multiplier: number | undefined;
}): number => {
  const multiplier = normalizeCandidateLimitMultiplier(input.multiplier);
  const span = input.offset - input.fetchOffset + input.topK;
  const heavyPenalty = input.includeHighlights || input.includeFacets ? 0.75 : 1;
  const candidateLimit = Math.ceil(span * multiplier * heavyPenalty) + 1;

  return Math.min(5_000, Math.max(input.topK + 1, candidateLimit));
};

const resolveNextOffset = (input: {
  readonly offset: number;
  readonly fetchOffset: number;
  readonly fetchedRowCount: number;
  readonly pagePassages: readonly PassageSelection[];
  readonly hasMorePassages: boolean;
}): number | undefined => {
  if (!input.hasMorePassages) {
    return undefined;
  }
  if (input.pagePassages.length > 0) {
    const lastPagePassage = input.pagePassages[input.pagePassages.length - 1];
    return lastPagePassage.anchorRank;
  }
  const lastFetchedRank =
    input.fetchedRowCount === 0
      ? undefined
      : input.fetchOffset + input.fetchedRowCount;

  if (lastFetchedRank !== undefined && lastFetchedRank > input.offset) {
    return lastFetchedRank;
  }

  return input.offset + 1;
};

const normalizeCandidateLimitMultiplier = (value: number | undefined): number => {
  const resolved = value ?? 8;

  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new Error('candidateLimitMultiplier must be a positive integer.');
  }

  return Math.min(100, resolved);
};

const parseBackendType = (value: string): EmbeddingBackendType => {
  if (value === 'deterministic' || value === 'openai_compatible') {
    return value;
  }

  throw new Error(
    `Invalid EMBEDDING_BACKEND_TYPE "${value}". Expected deterministic|openai_compatible.`,
  );
};

const parseOptionalInteger = (value: string | undefined): number | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const parsed = Number(value);

  if (!Number.isInteger(parsed)) {
    throw new Error(`Expected integer, got "${value}".`);
  }

  return parsed;
};

const fetchParticipantPreviewByRecordId = async (
  prisma: PrismaClient,
  recordIds: readonly string[],
): Promise<Readonly<Record<string, readonly { readonly personId: string; readonly displayName?: string; readonly roleKey: string }[]>>> => {
  const uniqueRecordIds = Array.from(new Set(recordIds));

  if (uniqueRecordIds.length === 0) {
    return {};
  }

  const rows = await prisma.$queryRawUnsafe<readonly ParticipantRow[]>(
    `
      SELECT
        rp.record_id::text AS "recordId",
        rp.person_id::text AS "personId",
        rp.role_key::text AS "roleKey",
        p.display_name::text AS "displayName"
      FROM record_participants rp
      JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.person, 'p')}
        ON p.id = rp.person_id
      WHERE rp.record_id = ANY($1::uuid[])
      ORDER BY rp.record_id, rp.role_key, p.display_name NULLS LAST
    `,
    uniqueRecordIds,
  );

  const grouped = rows.reduce<
    Record<string, readonly { readonly personId: string; readonly displayName?: string; readonly roleKey: string }[]>
  >(
    (accumulator, row) => ({
      ...accumulator,
      [row.recordId]: [
        ...(accumulator[row.recordId] ?? []),
        {
          personId: row.personId,
          displayName: normalizeString(row.displayName),
          roleKey: row.roleKey,
        },
      ].slice(0, 3),
    }),
    {},
  );

  return grouped;
};

interface PassagePreviewOptions {
  readonly query: string;
  readonly includeHighlights: boolean;
}

const mergeRankedCandidates = (
  candidates: readonly RankedCandidate[],
  preview: PassagePreviewOptions,
): readonly PassageSelection[] => {
  const merged = candidates.reduce<readonly PassageBuilder[]>(
    (accumulator, candidate) => {
      const absorbed = absorbCandidateTransitively({
        candidatePassage: createPassageBuilder(candidate),
        existingPassages: accumulator,
      });

      return [...absorbed.remainingPassages, absorbed.mergedPassage];
    },
    [],
  );

  const finalized = merged
    .map((builder) => toPassageSelection(builder, preview))
    .sort((left, right) => left.anchorRank - right.anchorRank);

  return finalized;
};

const absorbCandidateTransitively = (input: {
  readonly candidatePassage: PassageBuilder;
  readonly existingPassages: readonly PassageBuilder[];
}): {
  readonly mergedPassage: PassageBuilder;
  readonly remainingPassages: readonly PassageBuilder[];
} => {
  const partitioned = partitionPassages({
    passages: input.existingPassages,
    predicate: (existing) =>
      canMergePassageBuilders(existing, input.candidatePassage),
  });

  if (partitioned.matching.length === 0) {
    return {
      mergedPassage: input.candidatePassage,
      remainingPassages: input.existingPassages,
    };
  }

  const mergedPassage = partitioned.matching.reduce<PassageBuilder>(
    (accumulator, existing) =>
      mergePassageBuilders(accumulator, existing),
    input.candidatePassage,
  );

  return absorbCandidateTransitively({
    candidatePassage: mergedPassage,
    existingPassages: partitioned.nonMatching,
  });
};

const partitionPassages = (input: {
  readonly passages: readonly PassageBuilder[];
  readonly predicate: (passage: PassageBuilder) => boolean;
}): {
  readonly matching: readonly PassageBuilder[];
  readonly nonMatching: readonly PassageBuilder[];
} =>
  input.passages.reduce<{
    readonly matching: readonly PassageBuilder[];
    readonly nonMatching: readonly PassageBuilder[];
  }>(
    (accumulator, passage) =>
      input.predicate(passage)
        ? {
            matching: [...accumulator.matching, passage],
            nonMatching: accumulator.nonMatching,
          }
        : {
            matching: accumulator.matching,
            nonMatching: [...accumulator.nonMatching, passage],
          },
    {
      matching: [],
      nonMatching: [],
    },
  );

const canMergePassageBuilders = (
  left: PassageBuilder,
  right: PassageBuilder,
): boolean =>
  right.candidates.some((candidate) => canMergeCandidate(left, candidate)) ||
  left.candidates.some((candidate) => canMergeCandidate(right, candidate));

const mergePassageBuilders = (
  base: PassageBuilder,
  addition: PassageBuilder,
): PassageBuilder =>
  addition.candidates.reduce<PassageBuilder>(
    (accumulator, candidate) =>
      mergeCandidateIntoPassage(accumulator, candidate),
    base,
  );

const createPassageBuilder = (candidate: RankedCandidate): PassageBuilder => ({
  recordId: candidate.recordId,
  recordVersionId: candidate.recordVersionId,
  recordVersion: candidate.recordVersion,
  sourceKey: candidate.sourceKey,
  collectionId: candidate.collectionId,
  recordTypeKey: candidate.recordTypeKey,
  modality: candidate.modality,
  occurredAt: candidate.occurredAt,
  externalId: candidate.externalId,
  title: candidate.title,
  authorPersonId: candidate.authorPersonId,
  authorDisplayName: candidate.authorDisplayName,
  windowKey: candidate.windowKey,
  anchor: candidate,
  anchorRank: candidate.rank,
  bestScores: candidate.scores,
  candidates: [candidate],
  charStart: candidate.charStart ?? undefined,
  charEnd: candidate.charEnd ?? undefined,
  startMs: candidate.startMs ?? undefined,
  endMs: candidate.endMs ?? undefined,
  minChunkIndex: candidate.chunkIndex,
  maxChunkIndex: candidate.chunkIndex,
});

const mergeCandidateIntoPassage = (
  existing: PassageBuilder,
  candidate: RankedCandidate,
): PassageBuilder => {
  const shouldReplaceAnchor =
    candidate.rank < existing.anchor.rank ||
    (candidate.rank === existing.anchor.rank &&
      candidate.textChunkId.localeCompare(existing.anchor.textChunkId) < 0);

  return {
    ...existing,
    anchor: shouldReplaceAnchor ? candidate : existing.anchor,
    anchorRank: Math.min(existing.anchorRank, candidate.rank),
    bestScores: maxScores(existing.bestScores, candidate.scores),
    candidates: [...existing.candidates, candidate],
    charStart: minOptional(existing.charStart, candidate.charStart ?? undefined),
    charEnd: maxOptional(existing.charEnd, candidate.charEnd ?? undefined),
    startMs: minOptionalBigInt(existing.startMs, candidate.startMs ?? undefined),
    endMs: maxOptionalBigInt(existing.endMs, candidate.endMs ?? undefined),
    minChunkIndex: Math.min(existing.minChunkIndex, candidate.chunkIndex),
    maxChunkIndex: Math.max(existing.maxChunkIndex, candidate.chunkIndex),
  };
};

const canMergeCandidate = (
  existing: PassageBuilder,
  candidate: RankedCandidate,
): boolean => {
  if (existing.recordId !== candidate.recordId) {
    return false;
  }

  if (
    existing.windowKey !== undefined &&
    candidate.windowKey !== undefined &&
    existing.windowKey !== candidate.windowKey
  ) {
    return false;
  }

  const hasCharOverlap =
    existing.charStart !== undefined &&
    existing.charEnd !== undefined &&
    candidate.charStart !== null &&
    candidate.charEnd !== null
      ? rangesOverlapOrTouch({
          leftStart: existing.charStart,
          leftEnd: existing.charEnd,
          rightStart: candidate.charStart,
          rightEnd: candidate.charEnd,
          tolerance: 64,
        })
      : false;

  if (hasCharOverlap) {
    return true;
  }

  const hasTimeOverlap =
    existing.startMs !== undefined &&
    existing.endMs !== undefined &&
    candidate.startMs !== null &&
    candidate.endMs !== null
      ? rangesOverlapOrTouchBigInt({
          leftStart: existing.startMs,
          leftEnd: existing.endMs,
          rightStart: candidate.startMs,
          rightEnd: candidate.endMs,
          tolerance: BigInt(120_000),
        })
      : false;

  if (hasTimeOverlap) {
    return true;
  }

  if (
    candidate.chunkTypeKey === existing.anchor.chunkTypeKey &&
    candidate.profileKey === existing.anchor.profileKey
  ) {
    return candidate.chunkIndex >= existing.minChunkIndex - 1 &&
      candidate.chunkIndex <= existing.maxChunkIndex + 1;
  }

  return false;
};

const toPassageSelection = (
  builder: PassageBuilder,
  preview: PassagePreviewOptions,
): PassageSelection => {
  const orderedCandidates = builder.candidates
    .slice()
    .sort(compareCandidatesByAppearance);
  const mergedText = orderedCandidates
    .map((candidate) => candidate.chunkText)
    .reduce<string>(
      (accumulator, chunkText) =>
        accumulator.length === 0
          ? chunkText
          : appendDeduplicatedText(accumulator, chunkText),
      '',
    )
    .trim();
  const anchor = builder.anchor;
  const passageRef = encodePassageRef({
    recordId: builder.recordId,
    recordVersionId: builder.recordVersionId,
    anchor: {
      textChunkId: anchor.textChunkId,
      chunkIndex: anchor.chunkIndex,
      charStart: anchor.charStart ?? undefined,
      charEnd: anchor.charEnd ?? undefined,
      startMs: anchor.startMs === null ? undefined : String(anchor.startMs),
      endMs: anchor.endMs === null ? undefined : String(anchor.endMs),
      windowKey: builder.windowKey,
      anchorRank: builder.anchorRank,
    },
  });
  const record = toRecordSummary({
    id: builder.recordId,
    sourceKey: builder.sourceKey,
    collectionId: builder.collectionId,
    recordTypeKey: builder.recordTypeKey,
    modality: builder.modality as RecordPassageHit['record']['modality'],
    occurredAt: builder.occurredAt,
    externalId: builder.externalId,
    title: builder.title,
    authorPersonId: builder.authorPersonId,
    authorDisplayName: builder.authorDisplayName,
  });
  const orientingLabel = resolveOrientingLabel({
    recordTypeKey: builder.recordTypeKey,
    occurredAt: builder.occurredAt,
    startMs: builder.startMs,
    windowKey: builder.windowKey,
  });
  const passagePreview = buildPassagePreview({
    text: mergedText,
    query: preview.query,
    maxCharacters: PASSAGE_TEXT_MAX_CHARS,
    includeHighlights: preview.includeHighlights,
  });

  return {
    recordId: builder.recordId,
    recordVersionId: builder.recordVersionId,
    recordVersion: builder.recordVersion,
    anchorRank: builder.anchorRank,
    scores: builder.bestScores,
    record,
    passage: {
      passageRef,
      text: passagePreview.text,
      anchorRank: builder.anchorRank,
      score: builder.bestScores,
      orientingLabel,
      additionalMatchesCount: Math.max(0, orderedCandidates.length - 1),
      highlights: passagePreview.highlights,
    },
    appearance: {
      startMs: builder.startMs,
      charStart: builder.charStart,
      chunkIndex: Math.min(
        ...orderedCandidates.map((candidate) => candidate.chunkIndex),
      ),
    },
    resourceVersion: builder.recordVersion,
    internals: {
      anchorChunk: {
        textChunkId: anchor.textChunkId,
        chunkTypeKey: anchor.chunkTypeKey,
        profileKey: anchor.profileKey,
        chunkIndex: anchor.chunkIndex,
        windowKey: builder.windowKey,
        ...(anchor.matchKind === undefined ? {} : { matchKind: anchor.matchKind }),
      },
      mergedChunkIds: orderedCandidates.map((candidate) => candidate.textChunkId),
    },
  };
};

// matchKind follows the lexical score it describes: keep the kind of the
// side whose lexical score wins the max. Merges keep the pinned=true /
// no-hybrid invariant: a pinned passage ranks by lexical tier, so a fused
// hybrid value from other merged chunks would contradict its ordering.
const maxScores = (left: CandidateScores, right: CandidateScores): SearchScore => {
  const pinned = left.pinned === true || right.pinned === true ? true : undefined;

  return {
    semantic: maxOptional(left.semantic, right.semantic),
    lexical: maxOptional(left.lexical, right.lexical),
    hybrid: pinned === true ? undefined : maxOptional(left.hybrid, right.hybrid),
    matchKind:
      (right.lexical ?? Number.NEGATIVE_INFINITY) >
      (left.lexical ?? Number.NEGATIVE_INFINITY)
        ? right.matchKind
        : (left.matchKind ?? right.matchKind),
    pinned,
  };
};

const buildRecordHits = (input: {
  readonly passages: readonly PassageSelection[];
  readonly participantPreviewByRecordId: Readonly<Record<string, readonly { readonly personId: string; readonly displayName?: string; readonly roleKey: string }[]>>;
  readonly includeInternals: boolean;
  readonly selectedChunkTypes: readonly string[] | undefined;
  readonly selectedProfileKey: string | undefined;
}): readonly RecordPassageHit[] => {
  const orderedRecordIds = input.passages.reduce<readonly string[]>(
    (accumulator, passage) =>
      accumulator.includes(passage.recordId)
        ? accumulator
        : [...accumulator, passage.recordId],
    [],
  );
  const passagesByRecordId = input.passages.reduce<
    Readonly<Record<string, readonly PassageSelection[]>>
  >(
    (accumulator, passage) => ({
      ...accumulator,
      [passage.recordId]: [...(accumulator[passage.recordId] ?? []), passage],
    }),
    {},
  );

  return orderedRecordIds.map<RecordPassageHit>((recordId) => {
    const recordPassages = (passagesByRecordId[recordId] ?? [])
      .slice()
      .sort(comparePassagesByAppearance);
    const first = recordPassages[0];
    const recordScores = recordPassages.reduce<SearchScore>(
      (accumulator, passage) => maxScores(accumulator, passage.scores),
      {},
    );
    const participantPreview = input.participantPreviewByRecordId[recordId] ?? [];
    const internals = input.includeInternals
      ? {
          selectedChunkTypes: input.selectedChunkTypes ?? [],
          selectedProfileKey: input.selectedProfileKey,
          passages: recordPassages
            .map((passage) => ({
              passageRef: passage.passage.passageRef,
              anchorRank: passage.anchorRank,
              ...(passage.internals ?? {}),
            })),
        }
      : undefined;

    return {
      hitType: 'record',
      score: recordScores,
      record: {
        ...first.record,
        participantsPreview: participantPreview,
      },
      version: {
        id: first.recordVersionId,
        version: first.recordVersion,
      },
      passages: recordPassages.map((passage) => passage.passage),
      internals,
      resources: {
        recordMarkdownUri: formatRecordResourceUri({
          recordId,
          view: 'agent',
          version: first.resourceVersion,
        }),
      },
    };
  });
};

const buildFacets = (
  hits: readonly RecordPassageHit[],
): Readonly<Record<string, Readonly<Record<string, number>>>> => {
  const sourceKeyFacet = hits.reduce<Record<string, number>>(
    (accumulator, hit) => ({
      ...accumulator,
      [hit.record.sourceKey]: (accumulator[hit.record.sourceKey] ?? 0) + 1,
    }),
    {},
  );
  const recordTypeFacet = hits.reduce<Record<string, number>>(
    (accumulator, hit) => ({
      ...accumulator,
      [hit.record.recordTypeKey]: (accumulator[hit.record.recordTypeKey] ?? 0) + 1,
    }),
    {},
  );

  return {
    sourceKey: sourceKeyFacet,
    recordTypeKey: recordTypeFacet,
  };
};

const compareCandidatesByAppearance = (
  left: RankedCandidate,
  right: RankedCandidate,
): number =>
  compareOptionalBigInt(left.startMs, right.startMs) ||
  compareOptionalNumber(left.charStart, right.charStart) ||
  left.chunkIndex - right.chunkIndex ||
  left.textChunkId.localeCompare(right.textChunkId);

const comparePassagesByAppearance = (
  left: PassageSelection,
  right: PassageSelection,
): number =>
  compareOptionalBigInt(left.appearance.startMs, right.appearance.startMs) ||
  compareOptionalNumber(left.appearance.charStart, right.appearance.charStart) ||
  left.appearance.chunkIndex - right.appearance.chunkIndex ||
  left.anchorRank - right.anchorRank;

const compareOptionalBigInt = (
  left: bigint | null | undefined,
  right: bigint | null | undefined,
): number => {
  if (left === undefined || left === null) {
    return right === undefined || right === null ? 0 : 1;
  }
  if (right === undefined || right === null) {
    return -1;
  }
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
};

const compareOptionalNumber = (
  left: number | null | undefined,
  right: number | null | undefined,
): number => {
  if (left === undefined || left === null) {
    return right === undefined || right === null ? 0 : 1;
  }
  if (right === undefined || right === null) {
    return -1;
  }

  return left - right;
};

const appendDeduplicatedText = (
  accumulated: string,
  nextChunkText: string,
): string => {
  const normalizedAccumulated = accumulated.trimEnd();
  const normalizedNext = nextChunkText.trim();

  if (normalizedNext.length === 0) {
    return normalizedAccumulated;
  }

  const maxOverlap = Math.min(
    normalizedAccumulated.length,
    normalizedNext.length,
  );
  const minimumOverlap =
    maxOverlap >= CONTENT_MERGE_OVERLAP_MIN
      ? CONTENT_MERGE_OVERLAP_MIN
      : CONTENT_MERGE_OVERLAP_FALLBACK;
  const overlapSize = Array.from({ length: maxOverlap - minimumOverlap + 1 })
    .map((_value, index) => maxOverlap - index)
    .find((size) =>
      normalizedAccumulated.endsWith(normalizedNext.slice(0, size)),
    );
  const suffix =
    overlapSize === undefined
      ? `\n${normalizedNext}`
      : normalizedNext.slice(overlapSize);

  return `${normalizedAccumulated}${suffix}`;
};

const resolveWindowKey = (
  row: Pick<
    SearchRow,
    | 'windowGroupKey'
    | 'recordTypeKey'
    | 'sourceKey'
    | 'startMs'
    | 'occurredAt'
    | 'externalId'
    | 'recordId'
  >,
): string | undefined => {
  const explicit = normalizeString(row.windowGroupKey);

  if (explicit !== undefined) {
    return explicit;
  }

  const messengerLike =
    row.recordTypeKey === 'telegram_chat_transcript' ||
    row.recordTypeKey === 'whatsapp_chat_transcript' ||
    row.recordTypeKey === 'messenger_thread_transcript' ||
    row.recordTypeKey === 'messenger_message' ||
    row.recordTypeKey === 'twitter_dm_transcript' ||
    row.recordTypeKey === 'twitter_dm_message' ||
    row.recordTypeKey === 'twitter_dm_event' ||
    row.sourceKey.includes('messenger');

  if (!messengerLike) {
    return undefined;
  }

  const anchorDate =
    row.startMs === null
      ? row.occurredAt
      : new Date(Number(row.startMs));

  if (anchorDate === null) {
    return undefined;
  }

  return `thread:${row.externalId ?? row.recordId}:${formatYearMonth(anchorDate)}`;
};

// Chat chunk spans carry epoch-millisecond bounds; other sources store offsets
// (for example milliseconds into a voice memo), so only chats anchor on startMs.
export const resolveOrientingLabel = (input: {
  readonly recordTypeKey: string;
  readonly occurredAt: Date | null;
  readonly startMs: bigint | undefined;
  readonly windowKey: string | undefined;
}): string | undefined => {
  const normalizedWindowKey = normalizeString(input.windowKey);
  const hasMessengerLabel =
    input.recordTypeKey === 'telegram_chat_transcript' ||
    input.recordTypeKey === 'whatsapp_chat_transcript' ||
    input.recordTypeKey === 'messenger_thread_transcript' ||
    input.recordTypeKey === 'messenger_message' ||
    input.recordTypeKey === 'twitter_dm_transcript' ||
    input.recordTypeKey === 'twitter_dm_message' ||
    input.recordTypeKey === 'twitter_dm_event';
  const anchorDate =
    hasMessengerLabel && input.startMs !== undefined
      ? new Date(Number(input.startMs))
      : input.occurredAt;
  const dateLabel =
    anchorDate === null ? undefined : anchorDate.toISOString().slice(0, 10);

  if (hasMessengerLabel) {
    if (dateLabel !== undefined && normalizedWindowKey !== undefined) {
      return `Chat ${dateLabel} (${normalizedWindowKey})`;
    }
    if (dateLabel !== undefined) {
      return `Chat ${dateLabel}`;
    }
    if (normalizedWindowKey !== undefined) {
      return `Chat ${normalizedWindowKey}`;
    }
  }

  if (input.recordTypeKey === 'note_page' || input.recordTypeKey === 'note_block') {
    return normalizedWindowKey === undefined
      ? undefined
      : `Outline ${normalizedWindowKey}`;
  }

  return dateLabel;
};

const formatYearMonth = (date: Date): string =>
  `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;

const rangesOverlapOrTouch = (input: {
  readonly leftStart: number;
  readonly leftEnd: number;
  readonly rightStart: number;
  readonly rightEnd: number;
  readonly tolerance: number;
}): boolean =>
  input.rightStart <= input.leftEnd + input.tolerance &&
  input.rightEnd >= input.leftStart - input.tolerance;

const rangesOverlapOrTouchBigInt = (input: {
  readonly leftStart: bigint;
  readonly leftEnd: bigint;
  readonly rightStart: bigint;
  readonly rightEnd: bigint;
  readonly tolerance: bigint;
}): boolean =>
  input.rightStart <= input.leftEnd + input.tolerance &&
  input.rightEnd >= input.leftStart - input.tolerance;

const minOptional = (
  left: number | undefined,
  right: number | undefined,
): number | undefined => {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }

  return Math.min(left, right);
};

const maxOptional = (
  left: number | undefined,
  right: number | undefined,
): number | undefined => {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }

  return Math.max(left, right);
};

const minOptionalBigInt = (
  left: bigint | undefined,
  right: bigint | undefined,
): bigint | undefined => {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }

  return left < right ? left : right;
};

const maxOptionalBigInt = (
  left: bigint | undefined,
  right: bigint | undefined,
): bigint | undefined => {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }

  return left > right ? left : right;
};

const normalizeString = (value: string | null | undefined): string | undefined => {
  if (value === null || value === undefined) {
    return undefined;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const normalizeStringList = (
  values: readonly string[] | undefined,
): readonly string[] | undefined => {
  const normalized = (values ?? [])
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const unique = Array.from(new Set(normalized));

  return unique.length === 0 ? undefined : unique;
};

const shiftSqlPlaceholders = (sql: string, offset: number): string =>
  sql.replace(/\$([0-9]+)/gu, (_value, group): string => {
    const parsed = Number(group);
    return `$${parsed + offset}`;
  });

const addParam = (
  state: {
    readonly params: readonly unknown[];
    readonly where: readonly string[];
  },
  value: unknown,
): {
  readonly state: {
    readonly params: readonly unknown[];
    readonly where: readonly string[];
  };
  readonly placeholder: string;
} => {
  const params = [...state.params, value];

  return {
    state: {
      params,
      where: state.where,
    },
    placeholder: `$${params.length}`,
  };
};

const addConditionWithParam = (
  state: {
    readonly params: readonly unknown[];
    readonly where: readonly string[];
  },
  value: unknown,
  condition: (placeholder: string) => string,
): {
  readonly params: readonly unknown[];
  readonly where: readonly string[];
} => {
  const withParam = addParam(state, value);

  return {
    params: withParam.state.params,
    where: [...withParam.state.where, condition(withParam.placeholder)],
  };
};
