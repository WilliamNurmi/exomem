import { PrismaClient } from '@prisma/client';

import { DEFAULT_RETRIEVAL_QUERY_INSTRUCTION } from '../ingestion/vectorization';

import { DOGFOODING_LOG_PATH, DOGFOODING_NOTE } from './dogfooding';
import { QUERY_INSTRUCTION_GUIDE } from './query-instruction-guidance';
import { SEARCH_SCORING_GUIDE } from './score-semantics';
import { DEFAULT_SEARCH_MODE } from './search-service';
import { listRecordViewMappings } from './view-registry';
import {
  ACTIVE_SQL_VIEW_NAMES,
  activeRecordWhere,
  activeRelationEndpointWhere,
  activeSourceWhere,
  qualifyActiveView,
} from './soft-delete';
import { CapabilitiesRequest, CapabilitiesResponse, RecordVisibilityExclusions } from './types';
import {
  buildVisibilityExclusionSql,
  normalizeVisibilityExclusions,
  withRecordExclusions,
  withSourceExclusions,
} from './visibility-exclusions';

interface ChunkTypeRow {
  readonly chunkTypeKey: string;
  readonly profileKeys: readonly string[];
}

interface StatsRow {
  readonly source_count: number;
  readonly record_count: number;
  readonly collection_count: number;
  readonly relation_count: number;
}

const SERVICE_DESCRIPTION =
  'Exomem personal-memory retrieval across a normalized graph of messages and notes.';
const TOOL_ALIAS_NOTE =
  'about and capabilities are the same tool and return identical payloads';

export const createCapabilitiesService = (input: {
  readonly prisma: PrismaClient;
  readonly serverVersion: string;
}): ((request: CapabilitiesRequest) => Promise<CapabilitiesResponse>) => {
  return async (request: CapabilitiesRequest): Promise<CapabilitiesResponse> => {
    const includeInternals =
      request.includeInternals ?? request.includeMappings ?? false;
    const visibleRecordWhere = withRecordExclusions(activeRecordWhere(), request.exclude);
    const visibleRelationEndpointWhere = withRecordExclusions(
      activeRelationEndpointWhere(),
      request.exclude,
    );
    const [sources, recordTypeRows, relationTypeRows, chunkTypes, statsRows] = await Promise.all([
      input.prisma.source.findMany({
        where: withSourceExclusions(activeSourceWhere(), request.exclude),
        select: {
          key: true,
          name: true,
          categoryKey: true,
        },
        orderBy: {
          key: 'asc',
        },
      }),
      input.prisma.record.findMany({
        where: visibleRecordWhere,
        distinct: ['recordTypeKey'],
        select: {
          recordTypeKey: true,
        },
        orderBy: {
          recordTypeKey: 'asc',
        },
      }),
      input.prisma.recordRelation.findMany({
        where: {
          fromRecord: {
            is: visibleRelationEndpointWhere,
          },
          toRecord: {
            is: visibleRelationEndpointWhere,
          },
        },
        distinct: ['relationTypeKey'],
        select: {
          relationTypeKey: true,
        },
        orderBy: {
          relationTypeKey: 'asc',
        },
      }),
      includeInternals
        ? queryChunkTypes(input.prisma, request.exclude)
        : Promise.resolve([]),
      request.includeStats
        ? queryStats(input.prisma, request.exclude)
        : Promise.resolve([]),
    ]);
    const stats: StatsRow | undefined = request.includeStats
      ? statsRows[0]
      : undefined;

    return {
      service: {
        name: 'exomem',
        description: SERVICE_DESCRIPTION,
        aliasNote: TOOL_ALIAS_NOTE,
      },
      serverVersion: input.serverVersion,
      schemaVersion: '1',
      features: {
        semanticSearch: true,
        lexicalSearch: true,
        hybridSearch: true,
        rerank: false,
        locationSearch: false,
        resources: true,
      },
      sources: sources.map((source) => ({
        sourceKey: source.key,
        name: source.name,
        categoryKey: source.categoryKey,
      })),
      recordTypeKeys: recordTypeRows.map((row) => row.recordTypeKey),
      relationTypeKeys: relationTypeRows.map((row) => row.relationTypeKey),
      defaults: {
        search: {
          mode: DEFAULT_SEARCH_MODE,
          topK: 20,
          maxTopK: 100,
          queryInstruction: DEFAULT_RETRIEVAL_QUERY_INSTRUCTION,
          queryInstructionGuide: QUERY_INSTRUCTION_GUIDE,
          scoring: SEARCH_SCORING_GUIDE,
          pagingHint: 'Prefer paging with cursor over very large topK requests.',
        },
        get: {
          textView: 'agent',
          format: 'markdown',
          maxChars: 20_000,
        },
      },
      feedback: {
        tool: 'log_feedback',
        dogfoodingLogPath: DOGFOODING_LOG_PATH,
        note: DOGFOODING_NOTE,
      },
      access: {
        channel: 'direct',
        remoteExposurePolicy: 'not_applied',
      },
      stats:
        stats !== undefined
          ? {
              sourceCount: stats.source_count,
              recordCount: stats.record_count,
              collectionCount: stats.collection_count,
              relationCount: stats.relation_count,
            }
          : undefined,
      internals: includeInternals
        ? {
            chunkTypes: chunkTypes.map((chunkType) => ({
              chunkTypeKey: chunkType.chunkTypeKey,
              profileKeys: chunkType.profileKeys,
            })),
            viewMappings: listRecordViewMappings().map((mapping) => ({
              recordTypeKey: mapping.recordTypeKey,
              views: {
                canonical: mapping.views.canonical,
                rendered: mapping.views.rendered,
                agent: mapping.views.agent,
              },
            })),
          }
        : undefined,
    };
  };
};

const queryChunkTypes = (
  prisma: PrismaClient,
  exclude: RecordVisibilityExclusions | undefined,
): Promise<readonly ChunkTypeRow[]> => {
  const exclusionSql = buildVisibilityExclusionSql({
    exclusions: exclude,
    recordAlias: 'r',
    sourceAlias: 's',
    existingParamCount: 0,
  });

  return prisma.$queryRawUnsafe<readonly ChunkTypeRow[]>(
    `
      SELECT
        tc.chunk_type_key::text AS "chunkTypeKey",
        ARRAY_AGG(DISTINCT tc.profile_key ORDER BY tc.profile_key)::text[] AS "profileKeys"
      FROM text_chunks tc
      JOIN record_versions rv
        ON rv.id = tc.record_version_id
      JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'r')}
        ON r.id = rv.record_id
      JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 's')}
        ON s.id = r.source_id
      WHERE ${['r.current_version_id = rv.id', ...exclusionSql.conditions].join(' AND ')}
      GROUP BY tc.chunk_type_key
      ORDER BY tc.chunk_type_key
    `,
    ...exclusionSql.params,
  );
};

const queryStats = (
  prisma: PrismaClient,
  exclude: RecordVisibilityExclusions | undefined,
): Promise<readonly StatsRow[]> => {
  const normalized = normalizeVisibilityExclusions(exclude);
  const excludedSourceKeys = normalized?.sourceKeys ?? [];
  const excludedCollectionIds = normalized?.collectionIds ?? [];
  const visibleRecordSql = (recordAlias: string, sourceAlias: string): string =>
    `(NOT (${sourceAlias}.key = ANY($1::text[])) AND (${recordAlias}.collection_id IS NULL OR NOT (${recordAlias}.collection_id = ANY($2::uuid[]))))`;

  return prisma.$queryRawUnsafe<readonly StatsRow[]>(
    `
      SELECT
        (SELECT COUNT(*)::int FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 's')}
          WHERE NOT (s.key = ANY($1::text[]))) AS source_count,
        (SELECT COUNT(*)::int FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'r')}
          JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 's')} ON s.id = r.source_id
          WHERE ${visibleRecordSql('r', 's')}) AS record_count,
        (SELECT COUNT(*)::int FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.collection, 'c')}
          JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 's')} ON s.id = c.source_id
          WHERE NOT (s.key = ANY($1::text[])) AND NOT (c.id = ANY($2::uuid[]))) AS collection_count,
        (SELECT COUNT(*)::int FROM record_relations rr
          JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'from_r')}
            ON from_r.id = rr.from_record_id
          JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 'from_s')}
            ON from_s.id = from_r.source_id
          JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'to_r')}
            ON to_r.id = rr.to_record_id
          JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 'to_s')}
            ON to_s.id = to_r.source_id
          WHERE ${visibleRecordSql('from_r', 'from_s')} AND ${visibleRecordSql('to_r', 'to_s')}
        ) AS relation_count
    `,
    excludedSourceKeys,
    excludedCollectionIds,
  );
};
