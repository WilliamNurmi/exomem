import { ContentModality, PrismaClient } from '@prisma/client';

import { formatRecordResourceUri } from './resource-uri';
import {
  ACTIVE_SQL_VIEW_NAMES,
  activeRelationEndpointWhere,
  qualifyActiveView,
} from './soft-delete';
import { normalizeNullableString, toRecordSummary } from './summary';
import { ExpandRequest, ExpandResponse, RecordSummary } from './types';
import { resolveRecordWithVersion } from './refs';

const DEFAULT_OUTLINE_RELATION_TYPE_KEY = 'outline_parent';

interface RelationRow {
  readonly fromRecordId: string;
  readonly toRecordId: string;
  readonly relationTypeKey: string;
  readonly metadata: unknown;
}

interface RecordSummaryRow {
  readonly id: string;
  readonly sourceKey: string;
  readonly collectionId: string | null;
  readonly recordTypeKey: string;
  readonly modality: ContentModality;
  readonly occurredAt: Date | null;
  readonly externalId: string | null;
  readonly title: string | null;
  readonly authorPersonId: string | null;
  readonly authorDisplayName: string | null;
  readonly snippet: string | null;
  readonly sourceOrderKey: string | null;
}

type OutlineExpansionItem = NonNullable<ExpandResponse['outline']>['ancestors'][number];
type LinkOutgoingItem = NonNullable<ExpandResponse['links']>['outgoing'][number];
type LinkIncomingItem = NonNullable<ExpandResponse['links']>['incoming'][number];
type LinkSubgraph = NonNullable<NonNullable<ExpandResponse['links']>['subgraph']>;

export const createExpandService = (input: {
  readonly prisma: PrismaClient;
}): ((request: ExpandRequest) => Promise<ExpandResponse>) => {
  return async (request: ExpandRequest): Promise<ExpandResponse> => {
    const resolved = await resolveRecordWithVersion(input.prisma, {
      ref: request.ref,
      version: 'current',
    });
    const focusSummary = await fetchRecordSummaryById(input.prisma, resolved.record.id);

    if (focusSummary === null) {
      throw new Error(`Record "${resolved.record.id}" no longer exists.`);
    }

    const includeRecordSnippets = request.include?.recordSnippets ?? false;
    const outline = await buildOutlineExpansion({
      prisma: input.prisma,
      request,
      focusRecordId: resolved.record.id,
      includeRecordSnippets,
    });
    const temporal = await buildTemporalExpansion({
      prisma: input.prisma,
      request,
      focus: focusSummary,
      includeRecordSnippets,
    });
    const links = await buildLinkExpansion({
      prisma: input.prisma,
      request,
      focusRecordId: resolved.record.id,
      includeRecordSnippets,
    });

    return {
      focus: {
        record: toRecordSummary(focusSummary),
      },
      outline,
      temporal,
      links,
      resources: {
        focusRecordMarkdownUri: formatRecordResourceUri({
          recordId: resolved.record.id,
          view: 'agent',
          version: 'current',
        }),
      },
    };
  };
};

const buildOutlineExpansion = async (input: {
  readonly prisma: PrismaClient;
  readonly request: ExpandRequest;
  readonly focusRecordId: string;
  readonly includeRecordSnippets: boolean;
}): Promise<ExpandResponse['outline']> => {
  const relationTypeKey =
    input.request.outline?.relationTypeKey ?? DEFAULT_OUTLINE_RELATION_TYPE_KEY;
  const ancestorsDepth = Math.max(0, input.request.outline?.ancestorsDepth ?? 2);
  const childrenDepth = Math.max(0, input.request.outline?.childrenDepth ?? 1);
  const includeSiblings = input.request.outline?.includeSiblings ?? true;
  const siblingLimit = Math.max(1, input.request.outline?.siblingLimit ?? 20);

  const ancestors = await collectAncestors({
    prisma: input.prisma,
    relationTypeKey,
    focusRecordId: input.focusRecordId,
    depth: ancestorsDepth,
    includeEdgeMetadata: input.request.include?.edgeMetadata ?? false,
    includeRecordSnippets: input.includeRecordSnippets,
  });
  const children = await collectChildren({
    prisma: input.prisma,
    relationTypeKey,
    focusRecordId: input.focusRecordId,
    depth: childrenDepth,
    includeEdgeMetadata: input.request.include?.edgeMetadata ?? false,
    includeRecordSnippets: input.includeRecordSnippets,
  });
  const siblings = includeSiblings
    ? await collectSiblings({
        prisma: input.prisma,
        relationTypeKey,
        focusRecordId: input.focusRecordId,
        siblingLimit,
        includeEdgeMetadata: input.request.include?.edgeMetadata ?? false,
        includeRecordSnippets: input.includeRecordSnippets,
      })
    : [];

  if (ancestors.length === 0 && siblings.length === 0 && children.length === 0) {
    return undefined;
  }

  return {
    ancestors,
    siblings,
    children,
  };
};

const collectAncestors = async (input: {
  readonly prisma: PrismaClient;
  readonly relationTypeKey: string;
  readonly focusRecordId: string;
  readonly depth: number;
  readonly includeEdgeMetadata: boolean;
  readonly includeRecordSnippets: boolean;
}): Promise<readonly OutlineExpansionItem[]> => {
  if (input.depth <= 0) {
    return [];
  }

  const results = await collectAncestorsRecursive({
    prisma: input.prisma,
    relationTypeKey: input.relationTypeKey,
    targetRecordId: input.focusRecordId,
    remainingDepth: input.depth,
  });

  const summaries = await fetchRecordSummaryMap(
    input.prisma,
    results.map((row) => row.fromRecordId),
  );

  return results
    .map<OutlineExpansionItem | undefined>((row) => {
      const summary = summaries[row.fromRecordId];

      if (summary === undefined) {
        return undefined;
      }

      return {
        record: toExpandRecordSummary(summary, input.includeRecordSnippets),
        edge: {
          relationTypeKey: row.relationTypeKey,
          metadata: input.includeEdgeMetadata
            ? compactRelationEdgeMetadata(row.metadata)
            : undefined,
        },
      };
    })
    .filter(isDefined);
};

const collectAncestorsRecursive = async (input: {
  readonly prisma: PrismaClient;
  readonly relationTypeKey: string;
  readonly targetRecordId: string;
  readonly remainingDepth: number;
}): Promise<readonly RelationRow[]> => {
  if (input.remainingDepth <= 0) {
    return [];
  }

  const direct = await fetchRelations(input.prisma, {
    toRecordIds: [input.targetRecordId],
    relationTypeKeys: [input.relationTypeKey],
    limit: 50,
  });

  if (direct.length === 0) {
    return [];
  }

  const parentRows = await Promise.all(
    direct.map((row) =>
      collectAncestorsRecursive({
        prisma: input.prisma,
        relationTypeKey: input.relationTypeKey,
        targetRecordId: row.fromRecordId,
        remainingDepth: input.remainingDepth - 1,
      }),
    ),
  );

  return [...direct, ...parentRows.flat()];
};

const collectChildren = async (input: {
  readonly prisma: PrismaClient;
  readonly relationTypeKey: string;
  readonly focusRecordId: string;
  readonly depth: number;
  readonly includeEdgeMetadata: boolean;
  readonly includeRecordSnippets: boolean;
}): Promise<readonly OutlineExpansionItem[]> => {
  if (input.depth <= 0) {
    return [];
  }

  const relations = await collectChildrenRecursive({
    prisma: input.prisma,
    relationTypeKey: input.relationTypeKey,
    sourceRecordId: input.focusRecordId,
    remainingDepth: input.depth,
  });
  const summaries = await fetchRecordSummaryMap(
    input.prisma,
    relations.map((relation) => relation.toRecordId),
  );

  return relations
    .map<OutlineExpansionItem | undefined>((relation) => {
      const summary = summaries[relation.toRecordId];

      if (summary === undefined) {
        return undefined;
      }

      return {
        record: toExpandRecordSummary(summary, input.includeRecordSnippets),
        edge: {
          relationTypeKey: relation.relationTypeKey,
          metadata: input.includeEdgeMetadata
            ? compactRelationEdgeMetadata(relation.metadata)
            : undefined,
        },
      };
    })
    .filter(isDefined);
};

const collectChildrenRecursive = async (input: {
  readonly prisma: PrismaClient;
  readonly relationTypeKey: string;
  readonly sourceRecordId: string;
  readonly remainingDepth: number;
}): Promise<readonly RelationRow[]> => {
  if (input.remainingDepth <= 0) {
    return [];
  }

  const direct = await fetchRelations(input.prisma, {
    fromRecordIds: [input.sourceRecordId],
    relationTypeKeys: [input.relationTypeKey],
    limit: 100,
  });

  if (direct.length === 0) {
    return [];
  }

  const nested = await Promise.all(
    direct.map((row) =>
      collectChildrenRecursive({
        prisma: input.prisma,
        relationTypeKey: input.relationTypeKey,
        sourceRecordId: row.toRecordId,
        remainingDepth: input.remainingDepth - 1,
      }),
    ),
  );

  return [...direct, ...nested.flat()];
};

const collectSiblings = async (input: {
  readonly prisma: PrismaClient;
  readonly relationTypeKey: string;
  readonly focusRecordId: string;
  readonly siblingLimit: number;
  readonly includeEdgeMetadata: boolean;
  readonly includeRecordSnippets: boolean;
}): Promise<readonly OutlineExpansionItem[]> => {
  const parents = await fetchRelations(input.prisma, {
    toRecordIds: [input.focusRecordId],
    relationTypeKeys: [input.relationTypeKey],
    limit: 10,
  });

  if (parents.length === 0) {
    return [];
  }

  const siblings = await fetchRelations(input.prisma, {
    fromRecordIds: Array.from(new Set(parents.map((parent) => parent.fromRecordId))),
    relationTypeKeys: [input.relationTypeKey],
    limit: input.siblingLimit + 1,
  });
  const filtered = siblings.filter((sibling) => sibling.toRecordId !== input.focusRecordId);
  const summaries = await fetchRecordSummaryMap(
    input.prisma,
    filtered.map((sibling) => sibling.toRecordId),
  );

  return filtered
    .slice(0, input.siblingLimit)
    .map<OutlineExpansionItem | undefined>((sibling) => {
      const summary = summaries[sibling.toRecordId];

      if (summary === undefined) {
        return undefined;
      }

      return {
        record: toExpandRecordSummary(summary, input.includeRecordSnippets),
        edge: {
          relationTypeKey: sibling.relationTypeKey,
          metadata: input.includeEdgeMetadata
            ? compactRelationEdgeMetadata(sibling.metadata)
            : undefined,
        },
      };
    })
    .filter(isDefined);
};

const buildTemporalExpansion = async (input: {
  readonly prisma: PrismaClient;
  readonly request: ExpandRequest;
  readonly focus: RecordSummaryRow;
  readonly includeRecordSnippets: boolean;
}): Promise<ExpandResponse['temporal']> => {
  const withinCollection = input.request.temporalContext?.withinCollection ?? true;

  if (withinCollection && input.focus.collectionId === null) {
    return undefined;
  }

  const beforeLimit = Math.max(0, input.request.temporalContext?.before ?? 10);
  const afterLimit = Math.max(0, input.request.temporalContext?.after ?? 10);

  if (beforeLimit === 0 && afterLimit === 0) {
    return undefined;
  }

  const [beforeRows, afterRows] = await Promise.all([
    beforeLimit === 0
      ? Promise.resolve([])
      : fetchTemporalRows({
          prisma: input.prisma,
          focus: input.focus,
          withinCollection,
          direction: 'before',
          limit: beforeLimit,
        }),
    afterLimit === 0
      ? Promise.resolve([])
      : fetchTemporalRows({
          prisma: input.prisma,
          focus: input.focus,
          withinCollection,
          direction: 'after',
          limit: afterLimit,
        }),
  ]);

  if (beforeRows.length === 0 && afterRows.length === 0) {
    return undefined;
  }

  return {
    before: beforeRows.map((row) => ({
      record: toExpandRecordSummary(row, input.includeRecordSnippets),
    })),
    after: afterRows.map((row) => ({
      record: toExpandRecordSummary(row, input.includeRecordSnippets),
    })),
  };
};

const fetchTemporalRows = async (input: {
  readonly prisma: PrismaClient;
  readonly focus: RecordSummaryRow;
  readonly withinCollection: boolean;
  readonly direction: 'before' | 'after';
  readonly limit: number;
}): Promise<readonly RecordSummaryRow[]> => {
  const rankComparison = input.direction === 'before' ? '<' : '>';
  const rankOrderDirection = input.direction === 'before' ? 'DESC' : 'ASC';
  const collectionScopeCondition = input.withinCollection
    ? 'r.collection_id = $1::uuid'
    : 'TRUE';
  const focusRecordPlaceholder = input.withinCollection ? '$2::text' : '$1::text';
  const limitPlaceholder = input.withinCollection ? '$3::int' : '$2::int';
  const query = `
      WITH ordered_records AS (
        SELECT
          r.id::text AS "id",
          s.key::text AS "sourceKey",
          r.collection_id::text AS "collectionId",
          r.record_type_key::text AS "recordTypeKey",
          r.modality AS "modality",
          r.occurred_at AS "occurredAt",
          r.external_id::text AS "externalId",
          rv.title::text AS "title",
          p.id::text AS "authorPersonId",
          p.display_name::text AS "authorDisplayName",
          LEFT(rv.body_text::text, 220)::text AS "snippet",
          r.source_order_key::text AS "sourceOrderKey",
          ROW_NUMBER() OVER (
            ORDER BY r.occurred_at ASC NULLS LAST, r.source_order_key ASC NULLS LAST, r.id ASC
          ) AS "timelineRank"
        FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'r')}
        JOIN record_versions rv
          ON rv.id = r.current_version_id
        JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 's')}
          ON s.id = r.source_id
        LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.person, 'p')}
          ON p.id = r.author_person_id
        WHERE ${collectionScopeCondition}
      ),
      focus_record AS (
        SELECT "timelineRank"
        FROM ordered_records
        WHERE "id" = ${focusRecordPlaceholder}
      )
      SELECT
        "id",
        "sourceKey",
        "collectionId",
        "recordTypeKey",
        "modality",
        "occurredAt",
        "externalId",
        "title",
        "authorPersonId",
        "authorDisplayName",
        "snippet",
        "sourceOrderKey"
      FROM ordered_records
      CROSS JOIN focus_record
      WHERE ordered_records."timelineRank" ${rankComparison} focus_record."timelineRank"
      ORDER BY ordered_records."timelineRank" ${rankOrderDirection}
      LIMIT ${limitPlaceholder}
    `;

  return input.withinCollection
    ? input.prisma.$queryRawUnsafe<readonly RecordSummaryRow[]>(
        query,
        input.focus.collectionId as string,
        input.focus.id,
        input.limit,
      )
    : input.prisma.$queryRawUnsafe<readonly RecordSummaryRow[]>(
        query,
        input.focus.id,
        input.limit,
      );
};

const buildLinkExpansion = async (input: {
  readonly prisma: PrismaClient;
  readonly request: ExpandRequest;
  readonly focusRecordId: string;
  readonly includeRecordSnippets: boolean;
}): Promise<ExpandResponse['links']> => {
  const outgoingLimit = Math.max(1, input.request.links?.outgoing?.limit ?? 50);
  const incomingLimit = Math.max(1, input.request.links?.incoming?.limit ?? 50);
  // The outline section already reports outline edges, so default link
  // expansion excludes them; requesting them explicitly still works.
  const outlineRelationTypeKey =
    input.request.outline?.relationTypeKey ?? DEFAULT_OUTLINE_RELATION_TYPE_KEY;
  const outgoingRelations = await fetchRelations(input.prisma, {
    fromRecordIds: [input.focusRecordId],
    relationTypeKeys: input.request.links?.outgoing?.relationTypeKeys,
    excludeRelationTypeKeys:
      input.request.links?.outgoing?.relationTypeKeys === undefined
        ? [outlineRelationTypeKey]
        : undefined,
    limit: outgoingLimit,
  });
  const incomingRelations = await fetchRelations(input.prisma, {
    toRecordIds: [input.focusRecordId],
    relationTypeKeys: input.request.links?.incoming?.relationTypeKeys,
    excludeRelationTypeKeys:
      input.request.links?.incoming?.relationTypeKeys === undefined
        ? [outlineRelationTypeKey]
        : undefined,
    limit: incomingLimit,
  });

  if (outgoingRelations.length === 0 && incomingRelations.length === 0) {
    return undefined;
  }

  const relatedIds = Array.from(
    new Set([
      ...outgoingRelations.map((relation) => relation.toRecordId),
      ...incomingRelations.map((relation) => relation.fromRecordId),
    ]),
  );
  const summaries = await fetchRecordSummaryMap(input.prisma, relatedIds);
  const includeEdgeMetadata = input.request.include?.edgeMetadata ?? false;
  const hops = input.request.links?.hops ?? 0;
  const subgraph =
    hops >= 2
      ? await buildSecondHopSubgraph({
          prisma: input.prisma,
          relatedIds,
          includeEdgeMetadata,
        })
      : undefined;

  return {
    outgoing: outgoingRelations
      .map<LinkOutgoingItem | undefined>((relation) => {
        const summary = summaries[relation.toRecordId];

        if (summary === undefined) {
          return undefined;
        }

        return {
          relationTypeKey: relation.relationTypeKey,
          to: {
            record: toExpandRecordSummary(summary, input.includeRecordSnippets),
          },
          metadata: includeEdgeMetadata
            ? compactRelationEdgeMetadata(relation.metadata)
            : undefined,
        };
      })
      .filter(isDefined),
    incoming: incomingRelations
      .map<LinkIncomingItem | undefined>((relation) => {
        const summary = summaries[relation.fromRecordId];

        if (summary === undefined) {
          return undefined;
        }

        return {
          relationTypeKey: relation.relationTypeKey,
          from: {
            record: toExpandRecordSummary(summary, input.includeRecordSnippets),
          },
          metadata: includeEdgeMetadata
            ? compactRelationEdgeMetadata(relation.metadata)
            : undefined,
        };
      })
      .filter(isDefined),
    subgraph,
  };
};

const buildSecondHopSubgraph = async (input: {
  readonly prisma: PrismaClient;
  readonly relatedIds: readonly string[];
  readonly includeEdgeMetadata: boolean;
}): Promise<LinkSubgraph | undefined> => {
  if (input.relatedIds.length === 0) {
    return undefined;
  }

  const edges = await fetchRelations(input.prisma, {
    fromRecordIds: input.relatedIds,
    limit: 200,
  });
  const nodeIds = Array.from(
    new Set([...input.relatedIds, ...edges.map((edge) => edge.toRecordId)]),
  );
  const nodeMap = await fetchRecordSummaryMap(input.prisma, nodeIds);
  const includedNodeIds = new Set(
    nodeIds.filter((nodeId) => nodeMap[nodeId] !== undefined),
  );
  const includedEdges = edges.filter(
    (edge) =>
      includedNodeIds.has(edge.fromRecordId) &&
      includedNodeIds.has(edge.toRecordId),
  );

  return {
    nodes: nodeIds
      .map((nodeId) => nodeMap[nodeId])
      .filter((value): value is RecordSummaryRow => value !== undefined)
      .map((row) => toRecordSummary(row)),
    edges: includedEdges.map((edge) => ({
      fromRecordId: edge.fromRecordId,
      toRecordId: edge.toRecordId,
      relationTypeKey: edge.relationTypeKey,
      ...(input.includeEdgeMetadata
        ? { metadata: compactRelationEdgeMetadata(edge.metadata) }
        : {}),
    })),
  };
};

const fetchRelations = async (
  prisma: PrismaClient,
  input: {
    readonly fromRecordIds?: readonly string[];
    readonly toRecordIds?: readonly string[];
    readonly relationTypeKeys?: readonly string[];
    readonly excludeRelationTypeKeys?: readonly string[];
    readonly limit?: number;
  },
): Promise<readonly RelationRow[]> => {
  const activeEndpointWhere = activeRelationEndpointWhere();
  const rows = await prisma.recordRelation.findMany({
    where: {
      fromRecord: {
        is: activeEndpointWhere,
      },
      toRecord: {
        is: activeEndpointWhere,
      },
      ...(input.fromRecordIds === undefined
        ? {}
        : {
            fromRecordId: {
              in: [...input.fromRecordIds],
            },
          }),
      ...(input.toRecordIds === undefined
        ? {}
        : {
            toRecordId: {
              in: [...input.toRecordIds],
            },
          }),
      ...(input.relationTypeKeys === undefined
        ? {}
        : {
            relationTypeKey: {
              in: [...input.relationTypeKeys],
            },
          }),
      ...(input.relationTypeKeys === undefined &&
      input.excludeRelationTypeKeys !== undefined
        ? {
            relationTypeKey: {
              notIn: [...input.excludeRelationTypeKeys],
            },
          }
        : {}),
    },
    select: {
      fromRecordId: true,
      toRecordId: true,
      relationTypeKey: true,
      metadata: true,
    },
    take: input.limit,
    orderBy: [
      { relationTypeKey: 'asc' },
      { fromRecordId: 'asc' },
      { toRecordId: 'asc' },
    ],
  });

  return rows.map((row) => ({
    fromRecordId: row.fromRecordId,
    toRecordId: row.toRecordId,
    relationTypeKey: row.relationTypeKey,
    metadata: row.metadata,
  }));
};

const fetchRecordSummaryById = async (
  prisma: PrismaClient,
  recordId: string,
): Promise<RecordSummaryRow | null> => {
  const rows = await fetchRecordSummaryMap(prisma, [recordId]);
  return rows[recordId] ?? null;
};

const fetchRecordSummaryMap = async (
  prisma: PrismaClient,
  recordIds: readonly string[],
): Promise<Readonly<Partial<Record<string, RecordSummaryRow>>>> => {
  const uniqueRecordIds = Array.from(new Set(recordIds));

  if (uniqueRecordIds.length === 0) {
    return {};
  }

  const rows = await prisma.$queryRawUnsafe<readonly RecordSummaryRow[]>(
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
        p.id::text AS "authorPersonId",
        p.display_name::text AS "authorDisplayName",
        LEFT(rv.body_text::text, 220)::text AS "snippet",
        r.source_order_key::text AS "sourceOrderKey"
      FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'r')}
      JOIN record_versions rv
        ON rv.id = r.current_version_id
      JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 's')}
        ON s.id = r.source_id
      LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.person, 'p')}
        ON p.id = r.author_person_id
      WHERE r.id = ANY($1::uuid[])
      ORDER BY r.id ASC
    `,
    uniqueRecordIds,
  );

  return rows.reduce<Readonly<Partial<Record<string, RecordSummaryRow>>>>(
    (accumulator, row) => ({
      ...accumulator,
      [row.id]: row,
    }),
    {},
  );
};

const toExpandRecordSummary = (
  row: RecordSummaryRow,
  includeSnippet: boolean,
): RecordSummary => ({
  ...toRecordSummary(row),
  snippet: includeSnippet ? normalizeNullableString(row.snippet) : undefined,
});

// Ingested relation metadata stores the primary occurrence's fields at the
// top level AND repeats them inside occurrences[]; compact the payload by
// dropping a single-entry occurrences array entirely and, for multi-occurrence
// edges, the top-level fields that just mirror occurrences[0].
const compactRelationEdgeMetadata = (metadata: unknown): unknown => {
  if (metadata === null || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return metadata;
  }

  const record = metadata as Readonly<Record<string, unknown>>;
  const occurrences = record.occurrences;

  if (!Array.isArray(occurrences) || occurrences.length === 0) {
    return metadata;
  }

  if (occurrences.length === 1) {
    return Object.fromEntries(
      Object.entries(record).filter(([key]) => key !== 'occurrences'),
    );
  }

  const first: unknown = occurrences[0];

  if (first === null || typeof first !== 'object' || Array.isArray(first)) {
    return metadata;
  }

  const firstRecord = first as Readonly<Record<string, unknown>>;

  return Object.fromEntries(
    Object.entries(record).filter(
      ([key, value]) =>
        !(key in firstRecord) ||
        JSON.stringify(value) !== JSON.stringify(firstRecord[key]),
    ),
  );
};

const isDefined = <T>(value: T | undefined): value is T => value !== undefined;
