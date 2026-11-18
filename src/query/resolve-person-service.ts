import { PrismaClient } from '@prisma/client';

import { ACTIVE_SQL_VIEW_NAMES, qualifyActiveView } from './soft-delete';
import { RecordVisibilityExclusions, ResolvePersonRequest, ResolvePersonResponse } from './types';
import {
  buildExcludedCollectionIdsSqlCondition,
  buildExcludedSourceKeysSqlCondition,
  normalizeVisibilityExclusions,
} from './visibility-exclusions';

interface PersonRow {
  readonly personId: string;
  readonly personDisplayName: string | null;
  readonly isPrimaryUser: boolean;
  readonly identityId: string | null;
  readonly sourceKey: string | null;
  readonly externalId: string | null;
  readonly username: string | null;
  readonly identityDisplayName: string | null;
  readonly profileUrl: string | null;
}

interface PersonMatch {
  readonly person: {
    readonly id: string;
    readonly displayName?: string;
    readonly isPrimaryUser: boolean;
  };
  readonly identities: readonly {
    readonly id: string;
    readonly sourceKey: string;
    readonly externalId?: string;
    readonly username?: string;
    readonly displayName?: string;
    readonly profileUrl?: string;
  }[];
  readonly score: number;
  readonly reasons: readonly string[];
}

export const createResolvePersonService = (input: {
  readonly prisma: PrismaClient;
}): ((request: ResolvePersonRequest) => Promise<ResolvePersonResponse>) => {
  return async (request: ResolvePersonRequest): Promise<ResolvePersonResponse> => {
    const query = normalizeQuery(request.query);
    const limit = normalizeLimit(request.limit, 10, 50);
    const baseParams =
      request.sourceKey === undefined
        ? [`%${query}%`]
        : [`%${query}%`, request.sourceKey];
    const visibility = buildPersonVisibilitySql({
      exclusions: request.exclude,
      existingParamCount: baseParams.length,
    });
    const queryParams = [...baseParams, ...visibility.params];

    const rows = await input.prisma.$queryRawUnsafe<readonly PersonRow[]>(
      `
        SELECT
          p.id::text AS "personId",
          p.display_name::text AS "personDisplayName",
          p.is_primary_user AS "isPrimaryUser",
          CASE
            WHEN pi.id IS NULL THEN NULL
            ELSE pi.id::text
          END AS "identityId",
          s.key::text AS "sourceKey",
          CASE
            WHEN pi.id IS NULL THEN NULL
            ELSE pi.external_id::text
          END AS "externalId",
          CASE
            WHEN pi.id IS NULL THEN NULL
            ELSE pi.username::text
          END AS "username",
          CASE
            WHEN pi.id IS NULL THEN NULL
            ELSE pi.display_name::text
          END AS "identityDisplayName",
          CASE
            WHEN pi.id IS NULL THEN NULL
            ELSE pi.profile_url::text
          END AS "profileUrl"
        FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.person, 'p')}
        LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.personIdentity, 'pi')}
          ON pi.person_id = p.id${visibility.identityJoinCondition}
        LEFT JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 's')}
          ON s.id = pi.source_id
        WHERE (
            p.display_name ILIKE $1::text
            OR (
              pi.id IS NOT NULL
              AND (
                pi.display_name ILIKE $1::text
                OR pi.username ILIKE $1::text
                OR pi.external_id ILIKE $1::text
              )
            )
          )
          ${request.sourceKey === undefined ? '' : 'AND s.key = $2::text'}
          ${visibility.personCondition}
        ORDER BY p.is_primary_user DESC, p.display_name ASC NULLS LAST, p.id ASC
      `,
      ...queryParams,
    );

    const groupedByPerson = rows.reduce<
      Partial<
        Record<string, PersonMatch>
      >
    >((accumulator, row) => {
      const existing = accumulator[row.personId];
      const rowScored = scorePersonMatch({
        query,
        personDisplayName: row.personDisplayName,
        identityDisplayName: row.identityDisplayName,
        username: row.username,
        externalId: row.externalId,
      });
      const base =
        existing ??
        buildInitialPersonMatch({
          row,
          scored: rowScored,
        });
      const nextIdentity =
        row.identityId === null || row.sourceKey === null
          ? undefined
          : {
              id: row.identityId,
              sourceKey: row.sourceKey,
              externalId: normalizeString(row.externalId),
              username: normalizeString(row.username),
              displayName: normalizeString(row.identityDisplayName),
              profileUrl: normalizeString(row.profileUrl),
            };
      const resolvedScore =
        rowScored.score > base.score
          ? {
              score: rowScored.score,
              reasons: rowScored.reasons,
            }
          : {
              score: base.score,
              reasons: base.reasons,
            };

      return {
        ...accumulator,
        [row.personId]: {
          ...base,
          ...resolvedScore,
          identities:
            nextIdentity === undefined
              ? base.identities
              : [...base.identities, nextIdentity],
        },
      };
    }, {});

    // Identity-bearing people outrank identity-less duplicates of the same
    // name so assistants get a usable personId at the top.
    const matches = Object.values(groupedByPerson)
      .filter((match): match is PersonMatch => match !== undefined)
      .map((match) => ({
        ...match,
        identities: dedupeIdentities(match.identities),
      }))
      .sort(
        (left, right) =>
          right.score - left.score ||
          Number(right.person.isPrimaryUser) - Number(left.person.isPrimaryUser) ||
          right.identities.length - left.identities.length ||
          (left.person.displayName ?? '').localeCompare(right.person.displayName ?? '') ||
          left.person.id.localeCompare(right.person.id),
      )
      .slice(0, limit);

    return {
      matches,
    };
  };
};

const buildInitialPersonMatch = (input: {
  readonly row: PersonRow;
  readonly scored: {
    readonly score: number;
    readonly reasons: readonly string[];
  };
}): PersonMatch => {
  return {
    person: {
      id: input.row.personId,
      displayName: normalizeString(input.row.personDisplayName),
      isPrimaryUser: input.row.isPrimaryUser,
    },
    identities: [],
    score: input.scored.score,
    reasons: input.scored.reasons,
  };
};

const scorePersonMatch = (input: {
  readonly query: string;
  readonly personDisplayName: string | null;
  readonly identityDisplayName: string | null;
  readonly username: string | null;
  readonly externalId: string | null;
}): {
  readonly score: number;
  readonly reasons: readonly string[];
} => {
  const normalizedQuery = input.query.toLowerCase();
  const person = normalizeString(input.personDisplayName)?.toLowerCase();
  const identity = normalizeString(input.identityDisplayName)?.toLowerCase();
  const username = normalizeString(input.username)?.toLowerCase();
  const externalId = normalizeString(input.externalId)?.toLowerCase();
  const candidateValues = [person, identity, username, externalId].filter(
    (value): value is string => value !== undefined,
  );

  const exactMatch = candidateValues.some((value) => value === normalizedQuery);
  const prefixMatch =
    !exactMatch &&
    candidateValues.some((value) => value.startsWith(normalizedQuery));
  const tokenMatch =
    !exactMatch &&
    !prefixMatch &&
    candidateValues.some((value) => value.includes(normalizedQuery));

  if (exactMatch) {
    return {
      score: 1,
      reasons: ['exact_match'],
    };
  }

  if (prefixMatch) {
    return {
      score: 0.82,
      reasons: ['prefix_match'],
    };
  }

  if (tokenMatch) {
    return {
      score: 0.64,
      reasons: ['token_match'],
    };
  }

  return {
    score: 0.2,
    reasons: ['fallback_match'],
  };
};

const normalizeQuery = (value: string): string => {
  const normalized = value.trim();

  if (normalized.length === 0) {
    throw new Error('query must not be empty.');
  }

  return normalized;
};

const normalizeLimit = (value: number | undefined, fallback: number, max: number): number => {
  const resolved = value ?? fallback;

  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw new Error('limit must be a positive integer.');
  }

  return Math.min(max, resolved);
};

const normalizeString = (value: string | null | undefined): string | undefined => {
  if (value === null || value === undefined) {
    return undefined;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const dedupeIdentities = (
  identities: readonly {
    readonly id: string;
    readonly sourceKey: string;
    readonly externalId?: string;
    readonly username?: string;
    readonly displayName?: string;
    readonly profileUrl?: string;
  }[],
): readonly {
  readonly id: string;
  readonly sourceKey: string;
  readonly externalId?: string;
  readonly username?: string;
  readonly displayName?: string;
  readonly profileUrl?: string;
}[] => {
  const seen = new Set<string>();

  return identities.filter((identity) => {
    if (seen.has(identity.id)) {
      return false;
    }

    seen.add(identity.id);
    return true;
  });
};

// With exclusions, identities from excluded sources are not joined and a person
// is visible only when they author or participate in at least one visible record.
const buildPersonVisibilitySql = (input: {
  readonly exclusions: RecordVisibilityExclusions | undefined;
  readonly existingParamCount: number;
}): {
  readonly identityJoinCondition: string;
  readonly personCondition: string;
  readonly params: readonly unknown[];
} => {
  const normalized = normalizeVisibilityExclusions(input.exclusions);

  if (normalized === undefined) {
    return {
      identityJoinCondition: '',
      personCondition: '',
      params: [],
    };
  }

  const sourceKeysPlaceholder = `$${input.existingParamCount + 1}`;
  const collectionIdsPlaceholder = `$${input.existingParamCount + 2}`;

  return {
    identityJoinCondition: `
          AND EXISTS (
            SELECT 1 FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 'pis')}
            WHERE pis.id = pi.source_id
              AND ${buildExcludedSourceKeysSqlCondition('pis', sourceKeysPlaceholder)}
          )`,
    personCondition: `
          AND EXISTS (
            SELECT 1
            FROM ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'vr')}
            JOIN ${qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.source, 'vs')}
              ON vs.id = vr.source_id
            WHERE (
                vr.author_person_id = p.id
                OR EXISTS (
                  SELECT 1 FROM record_participants vrp
                  WHERE vrp.record_id = vr.id AND vrp.person_id = p.id
                )
              )
              AND ${buildExcludedSourceKeysSqlCondition('vs', sourceKeysPlaceholder)}
              AND ${buildExcludedCollectionIdsSqlCondition('vr', collectionIdsPlaceholder)}
          )`,
    params: [normalized.sourceKeys, normalized.collectionIds],
  };
};
