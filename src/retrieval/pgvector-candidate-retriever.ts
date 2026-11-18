import { PrismaClient } from '@prisma/client';

import {
  compileLegacySearchFiltersSql,
  normalizeLegacySearchFilters,
} from '../query/filter-compiler';

import { toHalfvecLiteral } from './pgvector';
import { resolveVectorSearchSettings, VectorSearchMode } from './vector-search';
import { SearchCandidate, SearchFilters } from './types';

export interface PgVectorCandidateRetrievalRequest {
  readonly queryVector: readonly number[];
  readonly modelKey: string;
  readonly dimensions: number;
  readonly candidateLimit: number;
  readonly perProfileCandidateLimit?: number;
  readonly filters?: SearchFilters;
}

export interface PgVectorCandidateRetrieverConfig {
  readonly vectorSearch?: {
    readonly mode?: VectorSearchMode;
    readonly hnswEfSearchOverride?: number;
  };
}

export interface CandidateRetriever {
  readonly fetchCandidates: (
    request: PgVectorCandidateRetrievalRequest,
  ) => Promise<readonly SearchCandidate[]>;
}

interface CandidateRow {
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
  readonly recordVersionId: string;
  readonly recordId: string;
  readonly recordTypeKey: string;
  readonly occurredAt: Date | null;
  readonly authorPersonId: string | null;
  readonly sourceId: string;
  readonly sourceKey: string;
  readonly collectionId: string | null;
  readonly collectionExternalId: string | null;
  readonly collectionExternalPath: string | null;
  readonly collectionTitle: string | null;
  readonly distance: number;
}

interface SqlBuildState {
  readonly params: readonly unknown[];
  readonly whereConditions: readonly string[];
}

const VECTOR_SEARCH_TRANSACTION_TIMEOUT_MS = 300_000;
const VECTOR_SEARCH_TRANSACTION_MAX_WAIT_MS = 30_000;

export const createPgVectorCandidateRetriever = (
  prisma: PrismaClient,
  config: PgVectorCandidateRetrieverConfig = {},
): CandidateRetriever => ({
  fetchCandidates: async (
    request: PgVectorCandidateRetrievalRequest,
  ): Promise<readonly SearchCandidate[]> => {
    validateRequest(request);

    const vectorLiteral = toHalfvecLiteral(request.queryVector);
    const normalizedFilters = normalizeLegacySearchFilters(request.filters);
    const profileKeys = normalizedFilters?.profileKeys;
    const shouldFetchPerProfile =
      request.perProfileCandidateLimit !== undefined &&
      profileKeys !== undefined &&
      profileKeys.length > 1;

    const vectorLimit = shouldFetchPerProfile
      ? request.perProfileCandidateLimit
      : request.candidateLimit;
    const vectorSearchMode = config.vectorSearch?.mode ?? 'hnsw';
    const vectorSearchSettings = resolveVectorSearchSettings({
      mode: vectorSearchMode,
      requestedLimit: vectorLimit,
      hnswEfSearchOverride: config.vectorSearch?.hnswEfSearchOverride,
    });

    const buildResult = buildCandidateSql({
      vectorLiteral,
      modelKey: request.modelKey,
      dimensions: request.dimensions,
      candidateLimit: shouldFetchPerProfile
        ? request.candidateLimit
        : vectorSearchSettings.effectiveLimit,
      perProfileCandidateLimit: shouldFetchPerProfile
        ? vectorSearchSettings.effectiveLimit
        : request.perProfileCandidateLimit,
      filters: normalizedFilters,
    });

    const rows = await prisma.$transaction(
      async (tx) => {
        await vectorSearchSettings.sessionStatements.reduce<Promise<void>>(
          (promise, statement) =>
            promise.then(async () => {
              await tx.$executeRawUnsafe(statement);
            }),
          Promise.resolve(),
        );

        return tx.$queryRawUnsafe<readonly CandidateRow[]>(
          buildResult.sql,
          ...buildResult.params,
        );
      },
      {
        timeout: VECTOR_SEARCH_TRANSACTION_TIMEOUT_MS,
        maxWait: VECTOR_SEARCH_TRANSACTION_MAX_WAIT_MS,
      },
    );

    return rows.map((row) => toSearchCandidate(row, request.modelKey, request.dimensions));
  },
});

const validateRequest = (request: PgVectorCandidateRetrievalRequest): void => {
  if (request.modelKey.trim().length === 0) {
    throw new Error('modelKey must not be empty.');
  }

  if (!Number.isInteger(request.dimensions) || request.dimensions <= 0) {
    throw new Error('dimensions must be a positive integer.');
  }

  if (request.queryVector.length !== request.dimensions) {
    throw new Error(
      `Query vector length mismatch. Expected ${request.dimensions}, got ${request.queryVector.length}.`,
    );
  }

  if (!Number.isInteger(request.candidateLimit) || request.candidateLimit <= 0) {
    throw new Error('candidateLimit must be a positive integer.');
  }

  if (
    request.perProfileCandidateLimit !== undefined &&
    (!Number.isInteger(request.perProfileCandidateLimit) ||
      request.perProfileCandidateLimit <= 0)
  ) {
    throw new Error('perProfileCandidateLimit must be a positive integer.');
  }

  const occurredAtStart = request.filters?.occurredAtStart;
  const occurredAtEnd = request.filters?.occurredAtEnd;

  if (occurredAtStart !== undefined && Number.isNaN(occurredAtStart.valueOf())) {
    throw new Error('occurredAtStart must be a valid Date.');
  }

  if (occurredAtEnd !== undefined && Number.isNaN(occurredAtEnd.valueOf())) {
    throw new Error('occurredAtEnd must be a valid Date.');
  }

  if (
    occurredAtStart !== undefined &&
    occurredAtEnd !== undefined &&
    occurredAtStart.valueOf() > occurredAtEnd.valueOf()
  ) {
    throw new Error('occurredAtStart must be earlier than occurredAtEnd.');
  }
};

const buildCandidateSql = (options: {
  readonly vectorLiteral: string;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly candidateLimit: number;
  readonly perProfileCandidateLimit: number | undefined;
  readonly filters: SearchFilters | undefined;
}): { readonly sql: string; readonly params: readonly unknown[] } => {
  const chunkStartAtExpression = [
    'COALESCE(',
    '  to_timestamp(tc.start_ms::double precision / 1000.0),',
    '  to_timestamp(tc.end_ms::double precision / 1000.0),',
    '  rv.start_at,',
    '  rv.end_at,',
    '  r.occurred_at',
    ')',
  ].join('\n');

  const chunkEndAtExpression = [
    'COALESCE(',
    '  to_timestamp(tc.end_ms::double precision / 1000.0),',
    '  to_timestamp(tc.start_ms::double precision / 1000.0),',
    '  rv.end_at,',
    '  rv.start_at,',
    '  r.occurred_at',
    ')',
  ].join('\n');

  const initialState: SqlBuildState = {
    params: [options.vectorLiteral, options.modelKey, options.dimensions],
    whereConditions: [],
  };

  const compiledFilters = compileLegacySearchFiltersSql({
    filters: options.filters,
    chunkStartAtExpression,
    chunkEndAtExpression,
  });
  const stateWithFilters: SqlBuildState = {
    params: [...initialState.params, ...compiledFilters.params],
    whereConditions: compiledFilters.whereConditions.map((condition) =>
      shiftSqlPlaceholders(condition, initialState.params.length),
    ),
  };
  const whereClauses = [
    'ce.model_key = $2::text',
    'ce.dimensions = $3::int',
    'r.current_version_id = rv.id',
    ...stateWithFilters.whereConditions,
  ];
  const whereSql = whereClauses.length === 0 ? '' : whereClauses.join('\n        AND ');

  const filteredCte = `
    WITH filtered AS (
      SELECT
        ce.text_chunk_id AS text_chunk_id,
        ce.embedding AS embedding,
        ce.chunk_type_key AS chunk_type_key,
        ce.profile_key AS profile_key,
        tc.chunk_index AS chunk_index,
        tc.text AS chunk_text,
        tc.token_count AS token_count,
        tc.char_start AS char_start,
        tc.char_end AS char_end,
        tc.start_ms AS start_ms,
        tc.end_ms AS end_ms,
        tc.record_version_id AS record_version_id,
        rv.record_id AS record_id,
        r.record_type_key AS record_type_key,
        (${chunkStartAtExpression}) AS occurred_at,
        r.author_person_id AS author_person_id,
        r.source_id AS source_id,
        s.key AS source_key,
        r.collection_id AS collection_id,
        c.external_id AS collection_external_id,
        c.external_path AS collection_external_path,
        c.title AS collection_title
      FROM chunk_embeddings ce
      JOIN text_chunks tc
        ON tc.id = ce.text_chunk_id
      JOIN record_versions rv
        ON rv.id = tc.record_version_id
      JOIN records r
        ON r.id = rv.record_id
      JOIN sources s
        ON s.id = r.source_id
      LEFT JOIN collections c
        ON c.id = r.collection_id
      WHERE ${whereSql}
    )
  `;

  const distanceExpression = `(f.embedding::halfvec(${options.dimensions}) <=> ($1::text)::halfvec(${options.dimensions}))`;

  const profileKeys = options.filters?.profileKeys;
  const shouldFetchPerProfile =
    options.perProfileCandidateLimit !== undefined &&
    profileKeys !== undefined &&
    profileKeys.length > 1;

  if (!shouldFetchPerProfile) {
    const withLimit = addParam(stateWithFilters, options.candidateLimit);

    const candidatesCte = `
      , candidates AS (
        SELECT
          f.*,
          (${distanceExpression})::double precision AS distance
        FROM filtered f
        ORDER BY ${distanceExpression}, f.text_chunk_id
        LIMIT ${withLimit.placeholder}::int
      )
    `;

    return {
      sql: `${filteredCte}${candidatesCte}${finalSelectSql()}`,
      params: withLimit.state.params,
    };
  }

  const withPerProfileLimit = addParam(stateWithFilters, options.perProfileCandidateLimit);
  const subqueries = profileKeys.reduce<{
    readonly state: SqlBuildState;
    readonly fragments: readonly string[];
  }>(
    (accumulator, profileKey) => {
      const withProfile = addParam(accumulator.state, profileKey);

      const fragment = `
        (
          SELECT
            f.*,
            (${distanceExpression})::double precision AS distance
          FROM filtered f
          WHERE f.profile_key = ${withProfile.placeholder}::text
          ORDER BY ${distanceExpression}, f.text_chunk_id
          LIMIT ${withPerProfileLimit.placeholder}::int
        )
      `.trim();

      return {
        state: withProfile.state,
        fragments: [...accumulator.fragments, fragment],
      };
    },
    { state: withPerProfileLimit.state, fragments: [] },
  );

  const candidatesCte = `
    , candidates AS (
      ${subqueries.fragments.join('\n      UNION ALL\n      ')}
    )
  `;

  return {
    sql: `${filteredCte}${candidatesCte}${finalSelectSql()}`,
    params: subqueries.state.params,
  };
};

const finalSelectSql = (): string => `
  SELECT
    candidates.text_chunk_id::text AS "textChunkId",
    candidates.chunk_type_key::text AS "chunkTypeKey",
    candidates.profile_key::text AS "profileKey",
    candidates.chunk_index AS "chunkIndex",
    candidates.chunk_text::text AS "chunkText",
    candidates.token_count AS "tokenCount",
    candidates.char_start AS "charStart",
    candidates.char_end AS "charEnd",
    candidates.start_ms AS "startMs",
    candidates.end_ms AS "endMs",
    candidates.record_version_id::text AS "recordVersionId",
    candidates.record_id::text AS "recordId",
    candidates.record_type_key::text AS "recordTypeKey",
    candidates.occurred_at AS "occurredAt",
    candidates.author_person_id::text AS "authorPersonId",
    candidates.source_id::text AS "sourceId",
    candidates.source_key::text AS "sourceKey",
    candidates.collection_id::text AS "collectionId",
    candidates.collection_external_id::text AS "collectionExternalId",
    candidates.collection_external_path::text AS "collectionExternalPath",
    candidates.collection_title::text AS "collectionTitle",
    candidates.distance AS "distance"
  FROM candidates
  ORDER BY candidates.distance, candidates.text_chunk_id
`;

const addParam = (
  state: SqlBuildState,
  value: unknown,
): {
  readonly state: SqlBuildState;
  readonly placeholder: string;
} => {
  const nextParams = [...state.params, value];
  const placeholder = `$${nextParams.length}`;

  return {
    state: {
      ...state,
      params: nextParams,
    },
    placeholder,
  };
};

const shiftSqlPlaceholders = (sql: string, offset: number): string =>
  sql.replace(/\$([0-9]+)/gu, (_value, group): string => {
    const parsed = Number(group);

    return `$${parsed + offset}`;
  });

const toSearchCandidate = (
  row: CandidateRow,
  modelKey: string,
  dimensions: number,
): SearchCandidate => ({
  textChunkId: row.textChunkId,
  chunkTypeKey: row.chunkTypeKey,
  profileKey: row.profileKey,
  chunkIndex: row.chunkIndex,
  chunkText: row.chunkText,
  tokenCount: row.tokenCount,
  charStart: row.charStart,
  charEnd: row.charEnd,
  startMs: row.startMs,
  endMs: row.endMs,
  retrieval: {
    distance: row.distance,
    modelKey,
    dimensions,
  },
  provenance: {
    recordId: row.recordId,
    recordVersionId: row.recordVersionId,
    recordTypeKey: row.recordTypeKey,
    occurredAt: row.occurredAt,
    authorPersonId: row.authorPersonId,
    source: {
      id: row.sourceId,
      key: row.sourceKey,
    },
    collection:
      row.collectionId === null
        ? null
        : {
            id: row.collectionId,
            externalId: row.collectionExternalId,
            externalPath: row.collectionExternalPath,
            title: row.collectionTitle,
          },
  },
});
