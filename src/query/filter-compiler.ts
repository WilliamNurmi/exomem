import { PrismaClient } from '@prisma/client';

import { SearchFilters } from '../retrieval/types';

import {
  isDateOnlyString,
  localDateEndUtc,
  localDateStartUtc,
  resolveHomeTimezone,
} from './local-date';
import { visibleReactionFilter } from './chat-reactions';
import { resolveRecordRef } from './refs';
import { ACTIVE_SQL_VIEW_NAMES, qualifyActiveView } from './soft-delete';
import { ExomemFilter, MetadataPredicate, RecordRef } from './types';
import {
  buildExcludedCollectionIdsSqlCondition,
  buildExcludedSourceKeysSqlCondition,
  normalizeVisibilityExclusions,
} from './visibility-exclusions';

interface SqlBuildState {
  readonly params: readonly unknown[];
  readonly whereConditions: readonly string[];
}

export interface CompiledSqlFilter {
  readonly whereConditions: readonly string[];
  readonly params: readonly unknown[];
}

export interface ExomemFilterSqlAliases {
  readonly recordAlias: string;
  readonly versionAlias: string;
  readonly sourceAlias: string;
  readonly collectionAlias: string;
  readonly occurredAtStartExpression?: string;
  readonly occurredAtEndExpression?: string;
}

interface ResolvedRelationFilter {
  readonly relationTypeKeys?: readonly string[];
  readonly toRecordId?: string;
  readonly fromRecordId?: string;
}

interface ResolvedExomemFilter
  extends Omit<
    ExomemFilter,
    'hasOutgoingRelations' | 'hasIncomingRelations'
  > {
  readonly hasOutgoingRelations?: ResolvedRelationFilter;
  readonly hasIncomingRelations?: ResolvedRelationFilter;
}

interface NormalizedTimeRange {
  readonly gte?: Date;
  readonly lte?: Date;
}

interface NormalizedExomemFilter
  extends Omit<ResolvedExomemFilter, 'occurredAt' | 'startAt' | 'endAt'> {
  readonly occurredAt?: NormalizedTimeRange;
  readonly startAt?: NormalizedTimeRange;
  readonly endAt?: NormalizedTimeRange;
}

export const resolveRelationRefsInFilter = async (
  prisma: PrismaClient,
  filter: ExomemFilter | undefined,
): Promise<ResolvedExomemFilter | undefined> => {
  if (filter === undefined) {
    return undefined;
  }

  const outgoingToRecordId = await resolveOptionalRecordRef(
    prisma,
    filter.hasOutgoingRelations?.to,
  );
  const incomingFromRecordId = await resolveOptionalRecordRef(
    prisma,
    filter.hasIncomingRelations?.from,
  );

  return {
    ...filter,
    hasOutgoingRelations:
      filter.hasOutgoingRelations === undefined
        ? undefined
        : {
            relationTypeKeys: normalizeStringList(
              filter.hasOutgoingRelations.relationTypeKeys,
            ),
            toRecordId: outgoingToRecordId,
          },
    hasIncomingRelations:
      filter.hasIncomingRelations === undefined
        ? undefined
        : {
            relationTypeKeys: normalizeStringList(
              filter.hasIncomingRelations.relationTypeKeys,
            ),
            fromRecordId: incomingFromRecordId,
          },
  };
};

export const compileExomemFilterSql = (options: {
  readonly filter: ResolvedExomemFilter | undefined;
  readonly aliases: ExomemFilterSqlAliases;
}): CompiledSqlFilter => {
  const normalized = normalizeExomemFilter(options.filter);

  if (normalized === undefined) {
    return {
      whereConditions: [],
      params: [],
    };
  }

  const occurredAtStartExpression =
    options.aliases.occurredAtStartExpression ??
    `${options.aliases.recordAlias}.occurred_at`;
  const occurredAtEndExpression =
    options.aliases.occurredAtEndExpression ?? `${options.aliases.recordAlias}.occurred_at`;

  const initialState: SqlBuildState = {
    params: [],
    whereConditions: [],
  };

  const withSourceKeys = addArrayFilter({
    state: initialState,
    values: normalized.sourceKeys,
    condition: (placeholder) =>
      `${options.aliases.sourceAlias}.key = ANY(${placeholder}::text[])`,
  });

  const withSourceCategoryKeys = addArrayFilter({
    state: withSourceKeys,
    values: normalized.sourceCategoryKeys,
    condition: (placeholder) =>
      `${options.aliases.sourceAlias}.category_key = ANY(${placeholder}::text[])`,
  });

  const withCollectionIds = addArrayFilter({
    state: withSourceCategoryKeys,
    values: normalized.collectionIds,
    condition: (placeholder) =>
      `${options.aliases.recordAlias}.collection_id = ANY(${placeholder}::uuid[])`,
  });

  const withCollectionTypes = addArrayFilter({
    state: withCollectionIds,
    values: normalized.collectionTypeKeys,
    condition: (placeholder) =>
      `${options.aliases.collectionAlias}.collection_type_key = ANY(${placeholder}::text[])`,
  });

  const withRecordTypes = addArrayFilter({
    state: withCollectionTypes,
    values: normalized.recordTypeKeys,
    condition: (placeholder) =>
      `${options.aliases.recordAlias}.record_type_key = ANY(${placeholder}::text[])`,
  });

  const withModalities = addArrayFilter({
    state: withRecordTypes,
    values: normalized.modalities,
    condition: (placeholder) =>
      `${options.aliases.recordAlias}.modality = ANY(${placeholder}::"ContentModality"[])`,
  });

  const withOccurredAt = addTimeRangeFilter({
    state: withModalities,
    range: normalized.occurredAt,
    startExpression: occurredAtStartExpression,
    endExpression: occurredAtEndExpression,
  });

  const withStartAt = addTimeRangeFilter({
    state: withOccurredAt,
    range: normalized.startAt,
    startExpression: `${options.aliases.versionAlias}.start_at`,
    endExpression: `${options.aliases.versionAlias}.start_at`,
  });

  const withEndAt = addTimeRangeFilter({
    state: withStartAt,
    range: normalized.endAt,
    startExpression: `${options.aliases.versionAlias}.end_at`,
    endExpression: `${options.aliases.versionAlias}.end_at`,
  });

  const withPeople = addPeopleFilter({
    state: withEndAt,
    filter: normalized,
    aliases: options.aliases,
  });

  const withOutgoing = addOutgoingRelationFilter({
    state: withPeople,
    relation: normalized.hasOutgoingRelations,
    aliases: options.aliases,
  });

  const withIncoming = addIncomingRelationFilter({
    state: withOutgoing,
    relation: normalized.hasIncomingRelations,
    aliases: options.aliases,
  });

  const withMetadata = (normalized.metadata ?? []).reduce<SqlBuildState>(
    (state, predicate) =>
      addMetadataPredicate({
        state,
        predicate,
        excludedCollections: normalized.exclude?.collectionIds,
        aliases: options.aliases,
      }),
    withIncoming,
  );

  const withLocation = addLocationFilter({
    state: withMetadata,
    filter: normalized,
    aliases: options.aliases,
  });

  return addVisibilityExclusions({
    state: withLocation,
    filter: normalized,
    aliases: options.aliases,
  });
};

const addVisibilityExclusions = (input: {
  readonly state: SqlBuildState;
  readonly filter: NormalizedExomemFilter;
  readonly aliases: ExomemFilterSqlAliases;
}): SqlBuildState => {
  const exclusions = normalizeVisibilityExclusions(input.filter.exclude);

  const withExcludedSources = addArrayFilter({
    state: input.state,
    values: exclusions?.sourceKeys,
    condition: (placeholder) =>
      buildExcludedSourceKeysSqlCondition(input.aliases.sourceAlias, placeholder),
  });

  return addArrayFilter({
    state: withExcludedSources,
    values: exclusions?.collectionIds,
    condition: (placeholder) =>
      buildExcludedCollectionIdsSqlCondition(input.aliases.recordAlias, placeholder),
  });
};

export const normalizeLegacySearchFilters = (
  filters: SearchFilters | undefined,
): SearchFilters | undefined => {
  if (filters === undefined) {
    return undefined;
  }

  const normalizedCollectionPathPrefixes = normalizeStringList(
    filters.collectionExternalPathPrefixes,
  );

  return {
    sourceIds: normalizeStringList(filters.sourceIds),
    sourceKeys: normalizeStringList(filters.sourceKeys),
    collectionIds: normalizeStringList(filters.collectionIds),
    collectionExternalPaths: normalizeStringList(filters.collectionExternalPaths),
    collectionExternalPathPrefixes: normalizeStringList(
      (normalizedCollectionPathPrefixes ?? []).map((value) => `${value}%`),
    ),
    personIds: normalizeStringList(filters.personIds),
    occurredAtStart: filters.occurredAtStart,
    occurredAtEnd: filters.occurredAtEnd,
    recordTypeKeys: normalizeStringList(filters.recordTypeKeys),
    chunkTypeKeys: normalizeStringList(filters.chunkTypeKeys),
    profileKeys: normalizeStringList(filters.profileKeys),
  };
};

export const compileLegacySearchFiltersSql = (input: {
  readonly filters: SearchFilters | undefined;
  readonly chunkStartAtExpression: string;
  readonly chunkEndAtExpression: string;
}): CompiledSqlFilter => {
  const filters = normalizeLegacySearchFilters(input.filters);

  if (filters === undefined) {
    return {
      whereConditions: [],
      params: [],
    };
  }

  const initialState: SqlBuildState = {
    params: [],
    whereConditions: [],
  };

  const withChunkTypes = addArrayFilter({
    state: initialState,
    values: filters.chunkTypeKeys,
    condition: (placeholder) => `ce.chunk_type_key = ANY(${placeholder}::text[])`,
  });

  const withProfiles = addArrayFilter({
    state: withChunkTypes,
    values: filters.profileKeys,
    condition: (placeholder) => `ce.profile_key = ANY(${placeholder}::text[])`,
  });

  const withRecordTypes = addArrayFilter({
    state: withProfiles,
    values: filters.recordTypeKeys,
    condition: (placeholder) => `r.record_type_key = ANY(${placeholder}::text[])`,
  });

  const withSourceIds = addArrayFilter({
    state: withRecordTypes,
    values: filters.sourceIds,
    condition: (placeholder) => `r.source_id = ANY(${placeholder}::uuid[])`,
  });

  const withSourceKeys = addArrayFilter({
    state: withSourceIds,
    values: filters.sourceKeys,
    condition: (placeholder) => `s.key = ANY(${placeholder}::text[])`,
  });

  const withCollectionIds = addArrayFilter({
    state: withSourceKeys,
    values: filters.collectionIds,
    condition: (placeholder) => `r.collection_id = ANY(${placeholder}::uuid[])`,
  });

  const withCollectionPaths = addArrayFilter({
    state: withCollectionIds,
    values: filters.collectionExternalPaths,
    condition: (placeholder) => `c.external_path = ANY(${placeholder}::text[])`,
  });

  const withCollectionPrefixes = addArrayFilter({
    state: withCollectionPaths,
    values: filters.collectionExternalPathPrefixes,
    condition: (placeholder) =>
      `(c.external_path IS NOT NULL AND c.external_path LIKE ANY(${placeholder}::text[]))`,
  });

  const withPeople = addArrayFilter({
    state: withCollectionPrefixes,
    values: filters.personIds,
    condition: (placeholder) =>
      [
        '(',
        `r.author_person_id = ANY(${placeholder}::uuid[])`,
        `OR EXISTS (SELECT 1 FROM record_participants rp WHERE rp.record_id = r.id AND rp.person_id = ANY(${placeholder}::uuid[]))`,
        ')',
      ].join('\n        '),
  });

  const withOccurredAtStart =
    filters.occurredAtStart === undefined
      ? withPeople
      : addConditionWithParam(withPeople, filters.occurredAtStart, (placeholder) =>
          `${input.chunkEndAtExpression} >= ${placeholder}::timestamptz`,
        );

  const withOccurredAtEnd =
    filters.occurredAtEnd === undefined
      ? withOccurredAtStart
      : addConditionWithParam(withOccurredAtStart, filters.occurredAtEnd, (placeholder) =>
          `${input.chunkStartAtExpression} <= ${placeholder}::timestamptz`,
        );

  return {
    whereConditions: withOccurredAtEnd.whereConditions,
    params: withOccurredAtEnd.params,
  };
};

const resolveOptionalRecordRef = async (
  prisma: PrismaClient,
  ref: RecordRef | undefined,
): Promise<string | undefined> => {
  if (ref === undefined) {
    return undefined;
  }

  const resolved = await resolveRecordRef(prisma, ref);
  return resolved.id;
};

const addTimeRangeFilter = (input: {
  readonly state: SqlBuildState;
  readonly range: { readonly gte?: Date; readonly lte?: Date } | undefined;
  readonly startExpression: string;
  readonly endExpression: string;
}): SqlBuildState => {
  const withGte =
    input.range?.gte === undefined
      ? input.state
      : addConditionWithParam(input.state, input.range.gte, (placeholder) =>
          `${input.endExpression} >= ${placeholder}::timestamptz`,
        );

  return input.range?.lte === undefined
    ? withGte
    : addConditionWithParam(withGte, input.range.lte, (placeholder) =>
        `${input.startExpression} <= ${placeholder}::timestamptz`,
      );
};

const addPeopleFilter = (input: {
  readonly state: SqlBuildState;
  readonly filter: NormalizedExomemFilter;
  readonly aliases: ExomemFilterSqlAliases;
}): SqlBuildState => {
  const people = input.filter.people;

  if (people === undefined) {
    return input.state;
  }

  const includeAuthor = people.includeAuthor ?? true;
  const includeParticipants = people.includeParticipants ?? true;
  const rolesAnyOf = normalizeStringList(people.rolesAnyOf);

  if (!includeAuthor && !includeParticipants) {
    throw new Error(
      'people filter requires includeAuthor and/or includeParticipants to be true.',
    );
  }

  if (!includeParticipants && rolesAnyOf !== undefined) {
    throw new Error('people.rolesAnyOf requires includeParticipants=true.');
  }

  const personIds = normalizeStringList(people.personIds);
  const identityIds = normalizeStringList(people.identityIds);

  const withPersonIds =
    personIds === undefined
      ? input.state
      : addConditionWithParam(input.state, personIds, (placeholder) =>
          buildPeopleIdCondition({
            type: 'person',
            placeholder,
            includeAuthor,
            includeParticipants,
            rolesAnyOf,
            aliases: input.aliases,
          }),
        );

  const withIdentityIds =
    identityIds === undefined
      ? withPersonIds
      : addConditionWithParam(withPersonIds, identityIds, (placeholder) =>
          buildPeopleIdCondition({
            type: 'identity',
            placeholder,
            includeAuthor,
            includeParticipants,
            rolesAnyOf,
            aliases: input.aliases,
          }),
        );

  const nameQuery = normalizeString(people.nameQuery);

  const withNameQuery =
    nameQuery === undefined
      ? withIdentityIds
      : addConditionWithParam(withIdentityIds, `%${nameQuery}%`, (placeholder) =>
          buildPeopleNameCondition({
            includeAuthor,
            includeParticipants,
            rolesAnyOf,
            aliases: input.aliases,
            placeholder,
          }),
        );

  const hasIdentityPredicate =
    personIds !== undefined || identityIds !== undefined || nameQuery !== undefined;

  return rolesAnyOf === undefined || hasIdentityPredicate
    ? withNameQuery
    : addConditionWithParam(withNameQuery, rolesAnyOf, (placeholder) =>
        buildPeopleRolesOnlyCondition({
          aliases: input.aliases,
          placeholder,
        }),
      );
};

const buildPeopleIdCondition = (input: {
  readonly type: 'person' | 'identity';
  readonly placeholder: string;
  readonly includeAuthor: boolean;
  readonly includeParticipants: boolean;
  readonly rolesAnyOf: readonly string[] | undefined;
  readonly aliases: ExomemFilterSqlAliases;
}): string => {
  const participantRoleCondition =
    input.rolesAnyOf === undefined
      ? ''
      : ` AND rp.role_key = ANY(${asArrayParam(input.rolesAnyOf, 'text[]')}::text[])`;
  const clauses = [
    input.includeAuthor
      ? buildPeopleIdAuthorClause({
          type: input.type,
          placeholder: input.placeholder,
          aliases: input.aliases,
        })
      : null,
    input.includeParticipants
      ? buildPeopleIdParticipantsClause({
          type: input.type,
          placeholder: input.placeholder,
          aliases: input.aliases,
          participantRoleCondition,
        })
      : null,
  ].filter((value): value is string => value !== null);

  return `(${clauses.join(' OR ')})`;
};

const buildPeopleIdAuthorClause = (input: {
  readonly type: 'person' | 'identity';
  readonly placeholder: string;
  readonly aliases: ExomemFilterSqlAliases;
}): string =>
  input.type === 'person'
    ? [
        'EXISTS (',
        '  SELECT 1',
        `  FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.person, 'p')}`,
        `  WHERE p.id = ${input.aliases.recordAlias}.author_person_id`,
        `    AND p.id = ANY(${input.placeholder}::uuid[])`,
        ')',
      ].join('\n')
    : [
        'EXISTS (',
        '  SELECT 1',
        `  FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.personIdentity, 'pi')}`,
        `  WHERE pi.id = ${input.aliases.recordAlias}.author_identity_id`,
        `    AND pi.id = ANY(${input.placeholder}::uuid[])`,
        ')',
      ].join('\n');

const buildPeopleIdParticipantsClause = (input: {
  readonly type: 'person' | 'identity';
  readonly placeholder: string;
  readonly aliases: ExomemFilterSqlAliases;
  readonly participantRoleCondition: string;
}): string =>
  input.type === 'person'
    ? [
        'EXISTS (',
        '  SELECT 1',
        '  FROM record_participants rp',
        `  JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.person, 'p')} ON p.id = rp.person_id`,
        `  WHERE rp.record_id = ${input.aliases.recordAlias}.id`,
        `    AND p.id = ANY(${input.placeholder}::uuid[])`,
        input.participantRoleCondition,
        ')',
      ].join('\n')
    : [
        'EXISTS (',
        '  SELECT 1',
        '  FROM record_participants rp',
        `  JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.personIdentity, 'pi')} ON pi.id = rp.person_identity_id`,
        `  WHERE rp.record_id = ${input.aliases.recordAlias}.id`,
        `    AND pi.id = ANY(${input.placeholder}::uuid[])`,
        input.participantRoleCondition,
        ')',
      ].join('\n');

const buildPeopleNameCondition = (input: {
  readonly includeAuthor: boolean;
  readonly includeParticipants: boolean;
  readonly rolesAnyOf: readonly string[] | undefined;
  readonly aliases: ExomemFilterSqlAliases;
  readonly placeholder: string;
}): string => {
  const participantRoleCondition =
    input.rolesAnyOf === undefined
      ? ''
      : ` AND rp.role_key = ANY(${asArrayParam(input.rolesAnyOf, 'text[]')}::text[])`;
  const clauses = [
    input.includeAuthor
      ? [
          'EXISTS (',
          '  SELECT 1',
          `  FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.person, 'p')}`,
          `  WHERE p.id = ${input.aliases.recordAlias}.author_person_id`,
          `    AND p.display_name ILIKE ${input.placeholder}::text`,
          ')',
          'OR EXISTS (',
          '  SELECT 1',
          `  FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.personIdentity, 'pi')}`,
          `  WHERE pi.id = ${input.aliases.recordAlias}.author_identity_id`,
          `    AND (pi.display_name ILIKE ${input.placeholder}::text OR pi.username ILIKE ${input.placeholder}::text)`,
          ')',
        ].join('\n')
      : null,
    input.includeParticipants
      ? [
          'EXISTS (',
          '  SELECT 1',
          '  FROM record_participants rp',
          `  LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.person, 'p')} ON p.id = rp.person_id`,
          `  LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.personIdentity, 'pi')} ON pi.id = rp.person_identity_id`,
          `  WHERE rp.record_id = ${input.aliases.recordAlias}.id`,
          '    AND (',
          `      (p.id IS NOT NULL AND p.display_name ILIKE ${input.placeholder}::text)`,
          `      OR (pi.id IS NOT NULL AND (pi.display_name ILIKE ${input.placeholder}::text OR pi.username ILIKE ${input.placeholder}::text))`,
          '    )',
          participantRoleCondition,
          ')',
        ].join('\n')
      : null,
  ].filter((value): value is string => value !== null);

  return `(${clauses.join(' OR ')})`;
};

const buildPeopleRolesOnlyCondition = (input: {
  readonly aliases: ExomemFilterSqlAliases;
  readonly placeholder: string;
}): string =>
  [
    'EXISTS (',
    '  SELECT 1',
    '  FROM record_participants rp',
    `  JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.person, 'p')} ON p.id = rp.person_id`,
    `  LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.personIdentity, 'pi')} ON pi.id = rp.person_identity_id`,
    `  WHERE rp.record_id = ${input.aliases.recordAlias}.id`,
    `    AND rp.role_key = ANY(${input.placeholder}::text[])`,
    '    AND (rp.person_identity_id IS NULL OR pi.id IS NOT NULL)',
    ')',
  ].join('\n');

const addOutgoingRelationFilter = (input: {
  readonly state: SqlBuildState;
  readonly relation: ResolvedRelationFilter | undefined;
  readonly aliases: ExomemFilterSqlAliases;
}): SqlBuildState => {
  if (input.relation === undefined) {
    return input.state;
  }

  const relationTypeKeys = normalizeStringList(input.relation.relationTypeKeys);
  if (input.relation.toRecordId !== undefined) {
    return addConditionWithParam(input.state, input.relation.toRecordId, (placeholder) =>
        buildRelationExistsCondition({
          aliases: input.aliases,
          direction: 'outgoing',
          endpointRecordCondition: `rr.to_record_id = ${placeholder}::uuid`,
          relationTypeCondition:
            relationTypeKeys === undefined
              ? undefined
              : `rr.relation_type_key = ANY(${asArrayParam(relationTypeKeys, 'text[]')}::text[])`,
        }),
      );
  }

  return relationTypeKeys === undefined
    ? addCondition(
        input.state,
        buildRelationExistsCondition({
          aliases: input.aliases,
          direction: 'outgoing',
        }),
      )
    : addConditionWithParam(input.state, relationTypeKeys, (placeholder) =>
        buildRelationExistsCondition({
          aliases: input.aliases,
          direction: 'outgoing',
          relationTypeCondition: `rr.relation_type_key = ANY(${placeholder}::text[])`,
        }),
      );
};

const addIncomingRelationFilter = (input: {
  readonly state: SqlBuildState;
  readonly relation: ResolvedRelationFilter | undefined;
  readonly aliases: ExomemFilterSqlAliases;
}): SqlBuildState => {
  if (input.relation === undefined) {
    return input.state;
  }

  const relationTypeKeys = normalizeStringList(input.relation.relationTypeKeys);
  if (input.relation.fromRecordId !== undefined) {
    return addConditionWithParam(input.state, input.relation.fromRecordId, (placeholder) =>
        buildRelationExistsCondition({
          aliases: input.aliases,
          direction: 'incoming',
          endpointRecordCondition: `rr.from_record_id = ${placeholder}::uuid`,
          relationTypeCondition:
            relationTypeKeys === undefined
              ? undefined
              : `rr.relation_type_key = ANY(${asArrayParam(relationTypeKeys, 'text[]')}::text[])`,
        }),
      );
  }

  return relationTypeKeys === undefined
    ? addCondition(
        input.state,
        buildRelationExistsCondition({
          aliases: input.aliases,
          direction: 'incoming',
        }),
      )
    : addConditionWithParam(input.state, relationTypeKeys, (placeholder) =>
        buildRelationExistsCondition({
          aliases: input.aliases,
          direction: 'incoming',
          relationTypeCondition: `rr.relation_type_key = ANY(${placeholder}::text[])`,
        }),
      );
};

const buildRelationExistsCondition = (input: {
  readonly aliases: ExomemFilterSqlAliases;
  readonly direction: 'outgoing' | 'incoming';
  readonly endpointRecordCondition?: string;
  readonly relationTypeCondition?: string;
}): string => {
  const endpointRecordIdExpression =
    input.direction === 'outgoing' ? 'rr.to_record_id' : 'rr.from_record_id';
  const localRecordCondition =
    input.direction === 'outgoing'
      ? `rr.from_record_id = ${input.aliases.recordAlias}.id`
      : `rr.to_record_id = ${input.aliases.recordAlias}.id`;
  const optionalConditions = [
    input.endpointRecordCondition,
    input.relationTypeCondition,
  ].filter((value): value is string => value !== undefined);

  return [
    'EXISTS (',
    '  SELECT 1',
    '  FROM record_relations rr',
    `  JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'related_record')} ON related_record.id = ${endpointRecordIdExpression}`,
    `  WHERE ${localRecordCondition}`,
    ...optionalConditions.map((condition) => `    AND ${condition}`),
    ')',
  ].join('\n');
};

const addMetadataPredicate = (input: {
  readonly state: SqlBuildState;
  readonly predicate: MetadataPredicate;
  readonly excludedCollections?: readonly string[];
  readonly aliases: ExomemFilterSqlAliases;
}): SqlBuildState => {
  const pathParts = normalizeMetadataPath(input.predicate.path);

  if (pathParts.length === 0) {
    throw new Error('metadata predicate path must not be empty.');
  }

  const target = resolveMetadataTarget(pathParts[0], input.aliases);
  const metadataPath = target.consumeFirstToken ? pathParts.slice(1) : pathParts;

  if (metadataPath.length === 0) {
    throw new Error(
      `metadata predicate path "${input.predicate.path}" must include JSON field segments.`
    );
  }

  const withPath = addParam(input.state, metadataPath);

  const stored = `(${target.expression} #> ${withPath.placeholder}::text[])`;
  if (input.predicate.op === 'exists') {
    return {
      params: withPath.state.params,
      whereConditions: [...withPath.state.whereConditions, `${stored} IS NOT NULL`],
    };
  }

  const recordAlias = input.aliases.recordAlias;
  const reactionFlag =
    target.expression === `${recordAlias}.metadata` &&
    metadataPath.length === 1 &&
    metadataPath[0] === 'has_reactions';
  const exclusions =
    reactionFlag && input.excludedCollections?.length
      ? addParam(withPath.state, input.excludedCollections)
      : undefined;
  const visibleValue = reactionFlag
    ? `CASE WHEN ${recordAlias}.record_type_key='apple_message' AND ${stored}='true'::jsonb
         THEN to_jsonb(${visibleReactionFilter("'[{}]'", exclusions?.placeholder, recordAlias)}) ELSE ${stored} END`
    : stored;
  const withValue = addParam(
    exclusions?.state ?? withPath.state,
    JSON.stringify(input.predicate.value)
  );
  const operator = input.predicate.op === 'eq' ? '=' : '@>';
  return {
    params: withValue.state.params,
    whereConditions: [
      ...withValue.state.whereConditions,
      `${visibleValue} ${operator} ${withValue.placeholder}::jsonb`,
    ],
  };
};

const addLocationFilter = (input: {
  readonly state: SqlBuildState;
  readonly filter: NormalizedExomemFilter;
  readonly aliases: ExomemFilterSqlAliases;
}): CompiledSqlFilter => {
  const location = input.filter.location;

  if (location?.near !== undefined) {
    throw new Error('location.near is not implemented yet.');
  }

  if (location?.capturedAt === undefined) {
    return {
      whereConditions: input.state.whereConditions,
      params: input.state.params,
    };
  }

  const range = {
    gte: parseOptionalTimeBound(location.capturedAt.gte, 'location.capturedAt.gte', 'gte'),
    lte: parseOptionalTimeBound(location.capturedAt.lte, 'location.capturedAt.lte', 'lte'),
  };

  if (range.gte === undefined && range.lte === undefined) {
    return {
      whereConditions: input.state.whereConditions,
      params: input.state.params,
    };
  }

  const withLowerBound =
    range.gte === undefined
      ? {
          state: input.state,
          placeholder: undefined,
        }
      : addParam(input.state, range.gte);
  const withUpperBound =
    range.lte === undefined
      ? {
          state: withLowerBound.state,
          placeholder: undefined,
        }
      : addParam(withLowerBound.state, range.lte);
  const mutatingConditions: string[] = [];
  const lowerBoundPlaceholder = withLowerBound.placeholder;
  const upperBoundPlaceholder = withUpperBound.placeholder;

  if (lowerBoundPlaceholder !== undefined) {
    mutatingConditions.push(`rl.captured_at >= ${lowerBoundPlaceholder}::timestamptz`);
  }
  if (upperBoundPlaceholder !== undefined) {
    mutatingConditions.push(`rl.captured_at <= ${upperBoundPlaceholder}::timestamptz`);
  }

  return {
    whereConditions: [
      ...withUpperBound.state.whereConditions,
      `EXISTS (SELECT 1 FROM record_locations rl WHERE rl.record_version_id = ${input.aliases.versionAlias}.id AND ${mutatingConditions.join(' AND ')})`,
    ],
    params: withUpperBound.state.params,
  };
};

const normalizeExomemFilter = (
  filter: ResolvedExomemFilter | undefined,
): NormalizedExomemFilter | undefined => {
  if (filter === undefined) {
    return undefined;
  }

  return {
    sourceKeys: normalizeStringList(filter.sourceKeys),
    sourceCategoryKeys: normalizeStringList(filter.sourceCategoryKeys),
    collectionIds: normalizeStringList(filter.collectionIds),
    collectionTypeKeys: normalizeStringList(filter.collectionTypeKeys),
    recordTypeKeys: normalizeStringList(filter.recordTypeKeys),
    modalities: normalizeEnumList(filter.modalities),
    occurredAt: normalizeTimeRange(filter.occurredAt, 'occurredAt'),
    startAt: normalizeTimeRange(filter.startAt, 'startAt'),
    endAt: normalizeTimeRange(filter.endAt, 'endAt'),
    people: filter.people,
    location: filter.location,
    metadata: filter.metadata,
    hasOutgoingRelations: filter.hasOutgoingRelations,
    hasIncomingRelations: filter.hasIncomingRelations,
    exclude: filter.exclude,
  };
};

const normalizeTimeRange = (
  range: { readonly gte?: string; readonly lte?: string } | undefined,
  field: string,
): { readonly gte?: Date; readonly lte?: Date } | undefined => {
  if (range === undefined) {
    return undefined;
  }

  const gte = parseOptionalTimeBound(range.gte, `${field}.gte`, 'gte');
  const lte = parseOptionalTimeBound(range.lte, `${field}.lte`, 'lte');

  if (gte !== undefined && lte !== undefined && gte.valueOf() > lte.valueOf()) {
    throw new Error(`${field}.gte must be <= ${field}.lte.`);
  }

  return {
    gte,
    lte,
  };
};

const parseOptionalTimeBound = (
  value: string | undefined,
  field: string,
  bound: 'gte' | 'lte',
): Date | undefined => {
  const normalized = normalizeString(value);

  if (normalized === undefined) {
    return undefined;
  }

  if (isDateOnlyString(normalized)) {
    const timeZone = resolveHomeTimezone();

    return bound === 'gte'
      ? localDateStartUtc(normalized, timeZone)
      : localDateEndUtc(normalized, timeZone);
  }

  const parsed = new Date(normalized);

  if (Number.isNaN(parsed.valueOf())) {
    throw new Error(`${field} must be a valid ISO date string, got "${normalized}".`);
  }

  return parsed;
};

const resolveMetadataTarget = (
  prefix: string,
  aliases: ExomemFilterSqlAliases,
): {
  readonly expression: string;
  readonly consumeFirstToken: boolean;
} => {
  if (prefix === 'record') {
    return {
      expression: `${aliases.recordAlias}.metadata`,
      consumeFirstToken: true,
    };
  }

  if (prefix === 'version') {
    return {
      expression: `${aliases.versionAlias}.metadata`,
      consumeFirstToken: true,
    };
  }

  if (prefix === 'source') {
    throw new Error(
      'metadata predicate path prefix "source" is not supported because sources.metadata is not available.',
    );
  }

  if (prefix === 'collection') {
    return {
      expression: `${aliases.collectionAlias}.metadata`,
      consumeFirstToken: true,
    };
  }

  return {
    expression: `${aliases.recordAlias}.metadata`,
    consumeFirstToken: false,
  };
};

const normalizeMetadataPath = (path: string): readonly string[] =>
  path
    .split('.')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

const normalizeString = (value: string | undefined): string | undefined => {
  if (value === undefined) {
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

const normalizeEnumList = <T extends string>(
  values: readonly T[] | undefined,
): readonly T[] | undefined => {
  const unique = Array.from(new Set(values ?? []));

  return unique.length === 0 ? undefined : unique;
};

const addArrayFilter = <T>(input: {
  readonly state: SqlBuildState;
  readonly values: readonly T[] | undefined;
  readonly condition: (placeholder: string) => string;
}): SqlBuildState => {
  if (input.values === undefined || input.values.length === 0) {
    return input.state;
  }

  return addConditionWithParam(input.state, input.values, input.condition);
};

const addParam = (
  state: SqlBuildState,
  value: unknown,
): {
  readonly state: SqlBuildState;
  readonly placeholder: string;
} => {
  const params = [...state.params, value];

  return {
    state: {
      params,
      whereConditions: state.whereConditions,
    },
    placeholder: `$${params.length}`,
  };
};

const addConditionWithParam = (
  state: SqlBuildState,
  value: unknown,
  condition: (placeholder: string) => string,
): SqlBuildState => {
  const withParam = addParam(state, value);

  return {
    params: withParam.state.params,
    whereConditions: [...withParam.state.whereConditions, condition(withParam.placeholder)],
  };
};

const addCondition = (
  state: SqlBuildState,
  condition: string,
): SqlBuildState => ({
  params: state.params,
  whereConditions: [...state.whereConditions, condition],
});

const asArrayParam = (
  values: readonly string[] | undefined,
  cast: string,
): string => {
  if (values === undefined || values.length === 0) {
    throw new Error(`Cannot build ${cast} parameter for empty list.`);
  }

  return `ARRAY[${values.map((value) => `'${value.replace(/'/gu, "''")}'`).join(', ')}]`;
};
