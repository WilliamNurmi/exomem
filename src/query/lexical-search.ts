import { PrismaClient } from '@prisma/client';

import { CompiledSqlFilter } from './filter-compiler';
import {
  ACTIVE_SQL_VIEW_NAMES,
  qualifyActiveView,
} from './soft-delete';

// Record-level tiers (title/alias/path) rank above chunk-level tiers
// (phrase/word match). Scores >= LEXICAL_PIN_THRESHOLD are treated as exact
// matches that hybrid fusion pins above pure-semantic hits.
export const LEXICAL_PIN_THRESHOLD = 0.8;

const TIER_EXACT_TITLE = 1.0;
const TIER_EXACT_ALIAS = 0.95;
const TIER_EXACT_EXTERNAL_ID = 0.92;
const TIER_TITLE_PREFIX = 0.75;
const TIER_TITLE_SUBSTRING = 0.65;
const TIER_EXACT_PHRASE = 0.85;
const TIER_PHRASE_TSQUERY = 0.8;
const TIER_WORD_MATCH_BASE = 0.2;
const TIER_WORD_MATCH_CAP = 0.5;

// word_match scores a range (base + ts_rank up to the cap); the map carries
// its cap so consumers can rank tiers uniformly.
export const LEXICAL_MATCH_KIND_TIER_SCORES: Readonly<Record<string, number>> = {
  exact_title: TIER_EXACT_TITLE,
  exact_alias: TIER_EXACT_ALIAS,
  exact_external_id: TIER_EXACT_EXTERNAL_ID,
  exact_phrase: TIER_EXACT_PHRASE,
  phrase: TIER_PHRASE_TSQUERY,
  title_prefix: TIER_TITLE_PREFIX,
  title_substring: TIER_TITLE_SUBSTRING,
  word_match: TIER_WORD_MATCH_CAP,
};

export interface LexicalSearchRow {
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
  readonly lexicalScore: number;
  readonly matchKind: string;
}

export interface LexicalCandidateQueryInput {
  readonly prisma: PrismaClient;
  readonly query: string;
  readonly compiledFilter: CompiledSqlFilter;
  readonly chunkTypeKeys: readonly string[] | undefined;
  readonly profileKey: string | undefined;
  readonly fetchLimit: number;
}

// Stored text mixes Unicode normalization forms (file-derived strings are NFD
// on macOS, typed text is mostly NFC). Postgres normalize() is too slow to
// run per row, so every comparison instead tries both variants of the QUERY.
interface QueryVariants {
  readonly nfc: string;
  readonly nfd: string;
}

export const fetchLexicalCandidates = async (
  input: LexicalCandidateQueryInput,
): Promise<readonly LexicalSearchRow[]> => {
  const collapsed = input.query.trim().replace(/\s+/gu, ' ');

  if (collapsed.length === 0) {
    return [];
  }

  const variants: QueryVariants = {
    nfc: collapsed.normalize('NFC'),
    nfd: collapsed.normalize('NFD'),
  };
  const [recordRows, chunkRows] = await Promise.all([
    fetchRecordLevelMatches(input, variants),
    fetchChunkLevelMatches(input, variants),
  ]);

  const bestByChunkId = [...recordRows, ...chunkRows].reduce<
    Readonly<Record<string, LexicalSearchRow | undefined>>
  >((accumulator, row) => {
    const existing = accumulator[row.textChunkId];

    return existing !== undefined && existing.lexicalScore >= row.lexicalScore
      ? accumulator
      : { ...accumulator, [row.textChunkId]: row };
  }, {});

  return Object.values(bestByChunkId)
    .filter((row): row is LexicalSearchRow => row !== undefined)
    .sort(
      (left, right) =>
        right.lexicalScore - left.lexicalScore ||
        left.textChunkId.localeCompare(right.textChunkId),
    )
    .slice(0, input.fetchLimit);
};

const SEARCH_ROW_COLUMNS = `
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
`;

// Title, alias, and path matches are record-level: they select the record's
// first chunk within the allowed chunk types as the passage anchor so the hit
// carries readable text.
const fetchRecordLevelMatches = async (
  input: LexicalCandidateQueryInput,
  variants: QueryVariants,
): Promise<readonly LexicalSearchRow[]> => {
  const loweredNfc = variants.nfc.toLowerCase();
  const loweredNfd = variants.nfd.toLowerCase();
  const mdStrippedNfc = loweredNfc.replace(/\.md$/iu, '');
  const mdStrippedNfd = loweredNfd.replace(/\.md$/iu, '');
  const state = createParamState([
    loweredNfc,
    loweredNfd,
    mdStrippedNfc,
    mdStrippedNfd,
    `${escapeLikePattern(loweredNfc)}%`,
    `${escapeLikePattern(loweredNfd)}%`,
    `%${escapeLikePattern(loweredNfc)}%`,
    `%${escapeLikePattern(loweredNfd)}%`,
  ]);
  const scopeConditions = buildScopeConditions({
    state,
    compiledFilter: input.compiledFilter,
    chunkTypeKeys: undefined,
    profileKey: undefined,
  });
  const chunkTypesParam =
    input.chunkTypeKeys === undefined
      ? { state: scopeConditions.state, placeholder: undefined }
      : addParam(scopeConditions.state, input.chunkTypeKeys);
  const profileParam =
    input.profileKey === undefined
      ? { state: chunkTypesParam.state, placeholder: undefined }
      : addParam(chunkTypesParam.state, input.profileKey);
  const limitParam = addParam(profileParam.state, input.fetchLimit);
  const whereClause =
    scopeConditions.conditions.length === 0
      ? 'TRUE'
      : scopeConditions.conditions.join('\n          AND ');
  const chunkWhereClause = [
    ...(chunkTypesParam.placeholder === undefined
      ? []
      : [`inner_tc.chunk_type_key = ANY(${chunkTypesParam.placeholder}::text[])`]),
    ...(profileParam.placeholder === undefined
      ? []
      : [`inner_tc.profile_key = ${profileParam.placeholder}::text`]),
  ].join(' AND ') || 'TRUE';
  // The anchor chunk follows the caller's chunk-type preference order so hits
  // lead with the primary readable view (e.g. page_rendered_section).
  const chunkOrderClause =
    chunkTypesParam.placeholder === undefined
      ? 'inner_tc.chunk_index, inner_tc.chunk_type_key, inner_tc.profile_key'
      : `array_position(${chunkTypesParam.placeholder}::text[], inner_tc.chunk_type_key), inner_tc.chunk_index, inner_tc.profile_key`;

  const rows = await input.prisma.$queryRawUnsafe<
    readonly (Omit<LexicalSearchRow, 'lexicalScore' | 'matchKind'> & {
      readonly lexicalScore: number | null;
      readonly matchKind: string | null;
    })[]
  >(
    `
      SELECT * FROM (
        -- Exact-title tier over ALL record types; the lower(title) btree
        -- keeps this branch an index lookup instead of a 350k-row scan.
        SELECT
          ${SEARCH_ROW_COLUMNS},
          ${String(TIER_EXACT_TITLE)}::double precision AS "lexicalScore",
          'exact_title'::text AS "matchKind"
        FROM record_versions rv
        JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'r')}
          ON r.id = rv.record_id AND r.current_version_id = rv.id
        JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 's')}
          ON s.id = r.source_id
        LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.collection, 'c')}
          ON c.id = r.collection_id
        LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.person, 'ap')}
          ON ap.id = r.author_person_id
        CROSS JOIN LATERAL (
          SELECT inner_tc.*
          FROM text_chunks inner_tc
          WHERE inner_tc.record_version_id = rv.id
            AND COALESCE(inner_tc.is_boilerplate, false) = false
            AND ${chunkWhereClause}
          ORDER BY ${chunkOrderClause}
          LIMIT 1
        ) tc
        WHERE lower(rv.title) IN ($1::text, $2::text)
          AND ${whereClause}
        UNION ALL
        -- Alias/path/title-affix tiers are note semantics (frontmatter
        -- aliases, vault paths), so they scan only note records.
        SELECT
          ${SEARCH_ROW_COLUMNS},
          match.lexical_score AS "lexicalScore",
          match.match_kind AS "matchKind"
        FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'r')}
        JOIN record_versions rv
          ON rv.id = r.current_version_id
        JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 's')}
          ON s.id = r.source_id
        LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.collection, 'c')}
          ON c.id = r.collection_id
        LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.person, 'ap')}
          ON ap.id = r.author_person_id
        CROSS JOIN LATERAL (
          SELECT
            CASE
              WHEN (
                jsonb_typeof(rv.metadata->'aliases') = 'array'
                AND EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements_text(rv.metadata->'aliases') alias(value)
                  WHERE lower(alias.value) IN ($1::text, $2::text)
                )
              ) THEN ${String(TIER_EXACT_ALIAS)}
              WHEN lower(r.external_id) IN ($1::text, $2::text, $3::text, $4::text) THEN ${String(TIER_EXACT_EXTERNAL_ID)}
              WHEN lower(rv.title) LIKE $5::text OR lower(rv.title) LIKE $6::text THEN ${String(TIER_TITLE_PREFIX)}
              WHEN lower(rv.title) LIKE $7::text OR lower(rv.title) LIKE $8::text THEN ${String(TIER_TITLE_SUBSTRING)}
            END AS lexical_score,
            CASE
              WHEN (
                jsonb_typeof(rv.metadata->'aliases') = 'array'
                AND EXISTS (
                  SELECT 1
                  FROM jsonb_array_elements_text(rv.metadata->'aliases') alias(value)
                  WHERE lower(alias.value) IN ($1::text, $2::text)
                )
              ) THEN 'exact_alias'
              WHEN lower(r.external_id) IN ($1::text, $2::text, $3::text, $4::text) THEN 'exact_external_id'
              WHEN lower(rv.title) LIKE $5::text OR lower(rv.title) LIKE $6::text THEN 'title_prefix'
              WHEN lower(rv.title) LIKE $7::text OR lower(rv.title) LIKE $8::text THEN 'title_substring'
            END AS match_kind
        ) match
        CROSS JOIN LATERAL (
          SELECT inner_tc.*
          FROM text_chunks inner_tc
          WHERE inner_tc.record_version_id = rv.id
            AND COALESCE(inner_tc.is_boilerplate, false) = false
            AND ${chunkWhereClause}
          ORDER BY ${chunkOrderClause}
          LIMIT 1
        ) tc
        WHERE r.record_type_key IN ('note_page', 'note_block')
          AND match.lexical_score IS NOT NULL
          AND ${whereClause}
      ) record_matches
      ORDER BY "lexicalScore" DESC, "recordId"
      LIMIT ${limitParam.placeholder}::int
    `,
    ...limitParam.state.params,
  );

  return rows.flatMap((row) =>
    row.lexicalScore === null || row.matchKind === null
      ? []
      : [{ ...row, lexicalScore: row.lexicalScore, matchKind: row.matchKind }],
  );
};

// Phrase and word matches are chunk-level: the matching chunk itself anchors
// the passage. Exact substring match ranks above a tsquery phrase match,
// which ranks above plain word matches (rank-capped below all phrase tiers).
// The two branches stay separate (UNION ALL) so the FTS branch can use the
// GIN tsvector index while the substring branch runs a plain ILIKE scan;
// an OR-combined WHERE would force tsvector computation on every row.
const fetchChunkLevelMatches = async (
  input: LexicalCandidateQueryInput,
  variants: QueryVariants,
): Promise<readonly LexicalSearchRow[]> => {
  const state = createParamState([
    variants.nfc,
    variants.nfd,
    `%${escapeLikePattern(variants.nfc)}%`,
    `%${escapeLikePattern(variants.nfd)}%`,
  ]);
  const scopeConditions = buildScopeConditions({
    state,
    compiledFilter: input.compiledFilter,
    chunkTypeKeys: input.chunkTypeKeys,
    profileKey: input.profileKey,
  });
  const limitParam = addParam(scopeConditions.state, input.fetchLimit);
  const whereClause =
    scopeConditions.conditions.length === 0
      ? 'TRUE'
      : scopeConditions.conditions.join('\n            AND ');
  const sharedJoins = `
      FROM text_chunks tc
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
      WHERE r.current_version_id = rv.id
        AND COALESCE(tc.is_boilerplate, false) = false
        AND ${whereClause}
  `;

  const rows = await input.prisma.$queryRawUnsafe<readonly LexicalSearchRow[]>(
    `
      SELECT * FROM (
        SELECT
          ${SEARCH_ROW_COLUMNS},
          ${String(TIER_EXACT_PHRASE)}::double precision AS "lexicalScore",
          'exact_phrase'::text AS "matchKind"
        ${sharedJoins}
          AND (tc.text ILIKE $3::text OR tc.text ILIKE $4::text)
        UNION ALL
        SELECT
          ${SEARCH_ROW_COLUMNS},
          CASE
            WHEN to_tsvector('simple', tc.text) @@ (phraseto_tsquery('simple', $1::text) || phraseto_tsquery('simple', $2::text))
            THEN ${String(TIER_PHRASE_TSQUERY)}
            ELSE LEAST(
              ${String(TIER_WORD_MATCH_CAP)},
              ${String(TIER_WORD_MATCH_BASE)} + ts_rank_cd(
                to_tsvector('simple', tc.text),
                websearch_to_tsquery('simple', $1::text) || websearch_to_tsquery('simple', $2::text)
              )
            )
          END::double precision AS "lexicalScore",
          CASE
            WHEN to_tsvector('simple', tc.text) @@ (phraseto_tsquery('simple', $1::text) || phraseto_tsquery('simple', $2::text))
            THEN 'phrase'
            ELSE 'word_match'
          END AS "matchKind"
        ${sharedJoins}
          AND to_tsvector('simple', tc.text) @@ (
            websearch_to_tsquery('simple', $1::text)
            || websearch_to_tsquery('simple', $2::text)
            || phraseto_tsquery('simple', $1::text)
            || phraseto_tsquery('simple', $2::text)
          )
      ) matches
      ORDER BY "lexicalScore" DESC, "textChunkId"
      LIMIT ${limitParam.placeholder}::int
    `,
    ...limitParam.state.params,
  );

  return rows;
};

interface ParamState {
  readonly params: readonly unknown[];
}

const createParamState = (params: readonly unknown[]): ParamState => ({
  params,
});

const addParam = (
  state: ParamState,
  value: unknown,
): { readonly state: ParamState; readonly placeholder: string } => {
  const params = [...state.params, value];

  return {
    state: { params },
    placeholder: `$${String(params.length)}`,
  };
};

const buildScopeConditions = (input: {
  readonly state: ParamState;
  readonly compiledFilter: CompiledSqlFilter;
  readonly chunkTypeKeys: readonly string[] | undefined;
  readonly profileKey: string | undefined;
}): { readonly state: ParamState; readonly conditions: readonly string[] } => {
  const offset = input.state.params.length;
  const filterConditions = input.compiledFilter.whereConditions.map((condition) =>
    shiftSqlPlaceholders(condition, offset),
  );
  const withFilterParams: ParamState = {
    params: [...input.state.params, ...input.compiledFilter.params],
  };
  const chunkScope = buildChunkScopeConditions({
    state: withFilterParams,
    chunkTypeKeys: input.chunkTypeKeys,
    profileKey: input.profileKey,
    chunkAlias: 'tc',
  });

  return {
    state: chunkScope.state,
    conditions: [...filterConditions, ...chunkScope.conditions],
  };
};

const buildChunkScopeConditions = (input: {
  readonly state: ParamState;
  readonly chunkTypeKeys: readonly string[] | undefined;
  readonly profileKey: string | undefined;
  readonly chunkAlias: string;
}): { readonly state: ParamState; readonly conditions: readonly string[] } => {
  const withChunkTypes =
    input.chunkTypeKeys === undefined
      ? { state: input.state, conditions: [] as readonly string[] }
      : (() => {
          const added = addParam(input.state, input.chunkTypeKeys);

          return {
            state: added.state,
            conditions: [
              `${input.chunkAlias}.chunk_type_key = ANY(${added.placeholder}::text[])`,
            ],
          };
        })();

  if (input.profileKey === undefined) {
    return withChunkTypes;
  }

  const added = addParam(withChunkTypes.state, input.profileKey);

  return {
    state: added.state,
    conditions: [
      ...withChunkTypes.conditions,
      `${input.chunkAlias}.profile_key = ${added.placeholder}::text`,
    ],
  };
};

const escapeLikePattern = (value: string): string =>
  value.replace(/[\\%_]/gu, (match) => `\\${match}`);

const shiftSqlPlaceholders = (sql: string, offset: number): string =>
  sql.replace(/\$([0-9]+)/gu, (_value, group): string => {
    const parsed = Number(group);

    return `$${String(parsed + offset)}`;
  });
