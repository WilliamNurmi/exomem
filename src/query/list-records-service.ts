import { visibleReactionFilter } from './chat-reactions';
import { ContentModality, PrismaClient } from '@prisma/client';

import { decodeOffsetCursor, encodeOffsetCursor } from './cursor';
import {
  compileExomemFilterSql,
  resolveRelationRefsInFilter,
} from './filter-compiler';
import { formatRecordResourceUri } from './resource-uri';
import { ACTIVE_SQL_VIEW_NAMES, qualifyActiveView } from './soft-delete';
import {
  ListRecordsRequest,
  ListRecordsResponse,
  TextViewKey,
} from './types';
import { resolveRecordViewMapping } from './view-registry';

interface RecordRow {
  readonly id: string;
  readonly sourceKey: string;
  readonly collectionId: string | null;
  readonly recordTypeKey: string;
  readonly modality: ContentModality;
  readonly occurredAt: Date | null;
  readonly externalId: string | null;
  readonly title: string | null;
  readonly bodyText: string | null;
  readonly recordVersionId: string;
}

interface SnippetRow {
  readonly recordId: string;
  readonly snippet: string;
}

interface SnippetTarget {
  readonly recordId: string;
  readonly recordVersionId: string;
  readonly chunkTypeKey: string;
  readonly profileKey?: string;
}

export const createListRecordsService = (input: {
  readonly prisma: PrismaClient;
}): ((request: ListRecordsRequest) => Promise<ListRecordsResponse>) => {
  return async (request: ListRecordsRequest): Promise<ListRecordsResponse> => {
    const sort = request.sort ?? 'occurredAt_desc';
    const offset = decodeOffsetCursor(request.cursor);
    const limit = normalizeLimit(request.limit, 50, 200);
    const resolvedFilter = await resolveRelationRefsInFilter(input.prisma, request.filter);
    const compiledFilter = compileExomemFilterSql({
      filter: resolvedFilter,
      aliases: {
        recordAlias: 'r',
        versionAlias: 'rv',
        sourceAlias: 's',
        collectionAlias: 'c',
      },
    });

    const sortClause = resolveSortClause(sort);
    const baseWhere = [
      'r.current_version_id = rv.id',
      ...compiledFilter.whereConditions,
    ];
    const reactionFilter = request.reaction
      ? addParam(
          { params: compiledFilter.params, where: baseWhere },
          JSON.stringify([request.reaction])
        )
      : undefined;
    const excludedCollections = request.filter?.exclude?.collectionIds;
    const protectedEvents = reactionFilter && excludedCollections?.length
      ? addParam(reactionFilter.state, excludedCollections)
      : undefined;
    if (reactionFilter) {
      baseWhere.push(visibleReactionFilter(reactionFilter.placeholder, protectedEvents?.placeholder));
    }
    const withLimit = addParam(
      {
        params: protectedEvents?.state.params ?? reactionFilter?.state.params ?? compiledFilter.params,
        where: baseWhere,
      },
      limit + 1
    );
    const withOffset = addParam(withLimit.state, offset);

    const rows = await input.prisma.$queryRawUnsafe<readonly RecordRow[]>(
      `
        SELECT
          r.id::text AS "id",
          s.key::text AS "sourceKey",
          r.collection_id::text AS "collectionId",
          r.record_type_key::text AS "recordTypeKey",
          r.modality AS "modality",
          r.occurred_at AS "occurredAt",
          r.external_id::text AS "externalId",
          rv.title::text AS "title",
          rv.body_text::text AS "bodyText",
          rv.id::text AS "recordVersionId"
        FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'r')}
        JOIN record_versions rv
          ON rv.id = r.current_version_id
        JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 's')}
          ON s.id = r.source_id
        LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.collection, 'c')}
          ON c.id = r.collection_id
        WHERE ${withOffset.state.where.join('\n          AND ')}
        ORDER BY ${sortClause}
        LIMIT ${withLimit.placeholder}::int
        OFFSET ${withOffset.placeholder}::int
      `,
      ...withOffset.state.params,
    );

    const pageRows = rows.slice(0, limit);
    const snippetsByRecordId = request.includeSnippets
      ? await fetchSnippets({
          prisma: input.prisma,
          rows: pageRows,
          textView: request.textView ?? 'rendered',
        })
      : {};

    return {
      records: pageRows.map((row) => ({
        id: row.id,
        externalRef:
          row.externalId === null
            ? undefined
            : {
                sourceKey: row.sourceKey,
                recordTypeKey: row.recordTypeKey,
                externalId: row.externalId,
              },
        sourceKey: row.sourceKey,
        collectionId: row.collectionId ?? undefined,
        recordTypeKey: row.recordTypeKey,
        modality: row.modality,
        occurredAt: row.occurredAt?.toISOString(),
        title: normalizeString(row.title),
        snippet: snippetsByRecordId[row.id],
        resources: {
          recordMarkdownUri: formatRecordResourceUri({
            recordId: row.id,
            view: 'agent',
            version: 'current',
          }),
        },
      })),
      nextCursor: rows.length > limit ? encodeOffsetCursor(offset + limit) : undefined,
    };
  };
};

const fetchSnippets = async (input: {
  readonly prisma: PrismaClient;
  readonly rows: readonly RecordRow[];
  readonly textView: Exclude<TextViewKey, 'agent'>;
}): Promise<Readonly<Record<string, string | undefined>>> => {
  const initial = input.rows.reduce<Record<string, string | undefined>>(
    (accumulator, row) => ({
      ...accumulator,
      [row.id]: normalizeString(row.bodyText) === undefined
        ? undefined
        : truncate(normalizeString(row.bodyText) as string, 240),
    }),
    {},
  );

  const rowsNeedingChunkSnippet = input.rows.filter(
    (row) => initial[row.id] === undefined,
  );

  if (rowsNeedingChunkSnippet.length === 0) {
    return initial;
  }

  const snippetTargets = rowsNeedingChunkSnippet
    .map<SnippetTarget | undefined>((row) => {
      const viewConfig = resolveRecordViewMapping(row.recordTypeKey).views[input.textView];

      if (viewConfig?.chunkTypeKey === undefined) {
        return undefined;
      }

      return {
        recordId: row.id,
        recordVersionId: row.recordVersionId,
        chunkTypeKey: viewConfig.chunkTypeKey,
        profileKey: viewConfig.profileKey,
      };
    })
    .filter(
      (
        target,
      ): target is SnippetTarget => target !== undefined,
    );

  if (snippetTargets.length === 0) {
    return initial;
  }

  const targetRecordIds = snippetTargets.map((target) => target.recordId);
  const targetRecordVersionIds = snippetTargets.map((target) => target.recordVersionId);
  const targetChunkTypes = snippetTargets.map((target) => target.chunkTypeKey);
  const targetProfileKeys = snippetTargets.map((target) => target.profileKey ?? '');

  const snippets = await input.prisma.$queryRawUnsafe<readonly SnippetRow[]>(
    `
      WITH snippet_targets AS (
        SELECT
          target_record_id::uuid AS record_id,
          target_record_version_id::uuid AS record_version_id,
          target_chunk_type::text AS chunk_type_key,
          NULLIF(target_profile_key::text, '') AS profile_key
        FROM UNNEST($2::uuid[], $3::uuid[], $4::text[], $5::text[]) AS target(
          target_record_id,
          target_record_version_id,
          target_chunk_type,
          target_profile_key
        )
      ),
      candidate_chunks AS (
        SELECT
          st.record_id::text AS "recordId",
          tc.profile_key::text AS "profileKey",
          tc.chunk_index AS "chunkIndex",
          tc.id::text AS "chunkId",
          tc.text::text AS "snippet",
          COUNT(*) OVER (
            PARTITION BY st.record_id, tc.profile_key
          ) AS "profileChunkCount"
        FROM snippet_targets st
        JOIN text_chunks tc
          ON tc.record_version_id = st.record_version_id
         AND tc.chunk_type_key = st.chunk_type_key
         AND (st.profile_key IS NULL OR tc.profile_key = st.profile_key)
        WHERE st.record_id = ANY($1::uuid[])
      ),
      selected_profiles AS (
        SELECT DISTINCT ON ("recordId")
          "recordId",
          "profileKey"
        FROM candidate_chunks
        ORDER BY "recordId", "profileChunkCount" DESC, "profileKey" ASC
      )
      SELECT DISTINCT ON (candidate_chunks."recordId")
        candidate_chunks."recordId",
        candidate_chunks."snippet"
      FROM candidate_chunks
      JOIN selected_profiles
        ON selected_profiles."recordId" = candidate_chunks."recordId"
       AND selected_profiles."profileKey" = candidate_chunks."profileKey"
      ORDER BY
        candidate_chunks."recordId",
        candidate_chunks."chunkIndex" ASC,
        candidate_chunks."chunkId" ASC
    `,
    rowsNeedingChunkSnippet.map((row) => row.id),
    targetRecordIds,
    targetRecordVersionIds,
    targetChunkTypes,
    targetProfileKeys,
  );

  return snippets.reduce<Record<string, string | undefined>>(
    (accumulator, row) => ({
      ...accumulator,
      [row.recordId]: truncate(row.snippet, 240),
    }),
    initial,
  );
};

const normalizeLimit = (value: number | undefined, fallback: number, max: number): number => {
  const resolved = value ?? fallback;

  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new Error('limit must be a positive integer.');
  }

  return Math.min(max, resolved);
};

const resolveSortClause = (sort: ListRecordsRequest['sort']): string => {
  if (sort === 'occurredAt_asc') {
    return 'r.occurred_at ASC NULLS LAST, r.source_order_key ASC NULLS LAST, r.id ASC';
  }

  if (sort === 'startAt_asc') {
    return 'rv.start_at ASC NULLS LAST, r.id ASC';
  }

  if (sort === 'startAt_desc') {
    return 'rv.start_at DESC NULLS LAST, r.id ASC';
  }

  return 'r.occurred_at DESC NULLS LAST, r.source_order_key DESC NULLS LAST, r.id ASC';
};

const normalizeString = (value: string | null | undefined): string | undefined => {
  if (value === null || value === undefined) {
    return undefined;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const truncate = (value: string, maxCharacters: number): string => {
  if (value.length <= maxCharacters) {
    return value;
  }

  return `${value.slice(0, Math.max(0, maxCharacters - 1))}…`;
};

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
