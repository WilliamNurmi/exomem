import { readFileSync, statSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { z } from 'zod';

import type { PrismaClient } from '@prisma/client';
import { legacyThreadId } from '../ingestion/telegram/legacy';
import { activeCollectionWhere } from './soft-delete';
import { REMOTE_FEEDBACK_NOTE } from './dogfooding';
import {
  CapabilitiesResponse,
  ExomemQueryServices,
  ExpandResponse,
  QueryChannel,
  RecordSummary,
  RecordVisibilityExclusions,
} from './types';
import { isRecordExcluded, normalizeVisibilityExclusions } from './visibility-exclusions';

// Remote exposure policy: a plain remote-visible flag per source and per
// collection. Absent file or absent key means visible. The policy is applied to
// requests on the channels listed in EXOMEM_MCP_POLICY_CHANNELS (default: the
// exomem.io relay). Nothing here models what the data is about.

export const DEFAULT_REMOTE_EXPOSURE_POLICY_PATH = resolve(
  __dirname,
  '../../config/remote-exposure.json',
);

const visibilityFlagSchema = z.strictObject({
  remote: z.boolean(),
});

const remoteExposurePolicySchema = z.strictObject({
  version: z.literal(1),
  sources: z.record(z.string().min(1), visibilityFlagSchema).default({}),
  collections: z.record(z.string().uuid(), visibilityFlagSchema).default({}),
});

export type RemoteExposurePolicy = z.infer<typeof remoteExposurePolicySchema>;

export const EMPTY_REMOTE_EXPOSURE_POLICY: RemoteExposurePolicy = {
  version: 1,
  sources: {},
  collections: {},
};

export class RecordNotVisibleError extends Error {
  constructor() {
    super(
      'This record is not available on this connection: its source or collection is marked local-only on the Exomem device.',
    );
    this.name = 'RecordNotVisibleError';
  }
}

export const parseRemoteExposurePolicy = (
  value: unknown,
  label: string,
): RemoteExposurePolicy => {
  const parsed = remoteExposurePolicySchema.safeParse(value);

  if (!parsed.success) {
    throw new Error(
      `Invalid remote exposure policy ${label}: ${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
        .join('; ')}`,
    );
  }

  return parsed.data;
};

export const loadRemoteExposurePolicy = (
  path: string = DEFAULT_REMOTE_EXPOSURE_POLICY_PATH,
): RemoteExposurePolicy => {
  const contents = readOptionalFile(path);

  if (contents === undefined) {
    return EMPTY_REMOTE_EXPOSURE_POLICY;
  }

  return parseRemoteExposurePolicy(parseJson(contents, path), path);
};

// Re-reads the policy file only when its modification time changes, so
// `pnpm exposure:set` takes effect without restarting the server. A malformed
// file throws on every read, which denies policy-scoped requests.
export const createRemoteExposurePolicyReader = (
  path: string = DEFAULT_REMOTE_EXPOSURE_POLICY_PATH,
): (() => RemoteExposurePolicy) => {
  const cache: {
    mtimeMs?: number;
    policy?: RemoteExposurePolicy;
  } = {};

  return () => {
    const mtimeMs = readOptionalMtime(path);

    if (mtimeMs === undefined) {
      return EMPTY_REMOTE_EXPOSURE_POLICY;
    }

    if (cache.policy !== undefined && cache.mtimeMs === mtimeMs) {
      return cache.policy;
    }

    const policy = loadRemoteExposurePolicy(path);

    cache.mtimeMs = mtimeMs;
    cache.policy = policy;

    return policy;
  };
};

export const serializeRemoteExposurePolicy = (policy: RemoteExposurePolicy): string =>
  `${JSON.stringify(
    {
      version: policy.version,
      sources: sortRecordKeys(policy.sources),
      collections: sortRecordKeys(policy.collections),
    },
    null,
    2,
  )}\n`;

export const saveRemoteExposurePolicy = (
  policy: RemoteExposurePolicy,
  path: string = DEFAULT_REMOTE_EXPOSURE_POLICY_PATH,
): void => {
  writeFileSync(path, serializeRemoteExposurePolicy(policy), 'utf8');
};

export const setSourceRemoteVisibility = (
  policy: RemoteExposurePolicy,
  sourceKey: string,
  remote: boolean,
): RemoteExposurePolicy => ({
  ...policy,
  sources: setVisibilityEntry(policy.sources, sourceKey, remote),
});

export const setCollectionRemoteVisibility = (
  policy: RemoteExposurePolicy,
  collectionId: string,
  remote: boolean,
): RemoteExposurePolicy => ({
  ...policy,
  collections: setVisibilityEntry(policy.collections, collectionId, remote),
});

export const listLocalOnlySourceKeys = (policy: RemoteExposurePolicy): readonly string[] =>
  listLocalOnlyKeys(policy.sources);

export const listLocalOnlyCollectionIds = (policy: RemoteExposurePolicy): readonly string[] =>
  listLocalOnlyKeys(policy.collections);

export const toVisibilityExclusions = (
  policy: RemoteExposurePolicy,
): RecordVisibilityExclusions => ({
  sourceKeys: listLocalOnlySourceKeys(policy),
  collectionIds: listLocalOnlyCollectionIds(policy),
});

// The old Telegram adapter keyed threads by a bare number. One such restriction can
// cover multiple native peer namespaces, including collections created before migration.
export async function inheritTelegramCollectionVisibility(
  prisma: PrismaClient,
  policy: RemoteExposurePolicy
) {
  const hidden = listLocalOnlyCollectionIds(policy);
  if (!hidden.length || listLocalOnlySourceKeys(policy).includes('telegram')) return policy;
  const legacy = await prisma.collection.findMany({
    where: {
      AND: [activeCollectionWhere(), { id: { in: [...hidden] }, source: { key: 'telegram' } }],
    },
    select: { collectionTypeKey: true, externalId: true, metadata: true },
  });
  const keys = new Set(
    legacy.flatMap((c) => {
      if (c.collectionTypeKey === 'messenger_thread' && c.externalId) return [c.externalId];
      const meta = c.metadata;
      return meta &&
        typeof meta === 'object' &&
        !Array.isArray(meta) &&
        typeof meta.legacy_thread_id === 'string'
        ? [meta.legacy_thread_id]
        : [];
    })
  );
  if (!keys.size) return policy;
  const peers = await prisma.collection.findMany({
    where: {
      AND: [
        activeCollectionWhere(),
        { source: { key: 'telegram' }, collectionTypeKey: 'telegram_chat' },
      ],
    },
    select: { id: true, externalId: true },
  });
  const inherited = peers.filter((c) => c.externalId && keys.has(legacyThreadId(c.externalId)));
  return {
    ...policy,
    collections: {
      ...policy.collections,
      ...Object.fromEntries(inherited.map((c) => [c.id, { remote: false }])),
    },
  };
}

export const createExposureScopedQueryServices = (
  services: ExomemQueryServices,
  input: {
    readonly policy: RemoteExposurePolicy;
    readonly channel: QueryChannel;
  },
): ExomemQueryServices => {
  const exclude = toVisibilityExclusions(input.policy);
  const scopedExclude =
    normalizeVisibilityExclusions(exclude) === undefined ? undefined : exclude;
  const withFilterExclusions = <T extends { readonly filter?: object }>(request: T): T =>
    scopedExclude === undefined
      ? request
      : {
          ...request,
          filter: {
            ...request.filter,
            exclude: scopedExclude,
          },
        };

  return {
    capabilities: async (request) =>
      scopeCapabilitiesResponse(
        await services.capabilities(
          scopedExclude === undefined
            ? request
            : {
                ...request,
                exclude: scopedExclude,
              },
        ),
        input.channel,
      ),
    search: (request) => services.search(withFilterExclusions(request)),
    listRecords: (request) => services.listRecords(withFilterExclusions(request)),
    listCollections: (request) => services.listCollections(withFilterExclusions(request)),
    resolvePerson: (request) =>
      services.resolvePerson(
        scopedExclude === undefined
          ? request
          : {
              ...request,
              exclude: scopedExclude,
            },
      ),
    get: async (request) => {
      const response = await services.get(
        scopedExclude ? { ...request, exclude: scopedExclude } : request,
      );

      if (isRecordExcluded(scopedExclude, response.record)) {
        throw new RecordNotVisibleError();
      }

      return response;
    },
    expand: async (request) => {
      const response = await services.expand(request);

      if (isRecordExcluded(scopedExclude, response.focus.record)) {
        throw new RecordNotVisibleError();
      }

      return filterExpandResponse(response, scopedExclude);
    },
    readAsset: (request) =>
      services.readAsset(
        scopedExclude === undefined
          ? request
          : {
              ...request,
              exclude: scopedExclude,
            },
      ),
  };
};

const scopeCapabilitiesResponse = (
  response: CapabilitiesResponse,
  channel: QueryChannel,
): CapabilitiesResponse => ({
  ...response,
  feedback:
    channel === 'relay'
      ? {
          tool: 'log_feedback',
          note: REMOTE_FEEDBACK_NOTE,
        }
      : response.feedback,
  access: {
    channel,
    remoteExposurePolicy: 'applied',
  },
});

const filterExpandResponse = (
  response: ExpandResponse,
  exclude: RecordVisibilityExclusions | undefined,
): ExpandResponse => {
  if (exclude === undefined) {
    return response;
  }

  const isVisible = (record: RecordSummary): boolean => !isRecordExcluded(exclude, record);
  const visibleNodes = response.links?.subgraph?.nodes.filter(isVisible);
  const visibleNodeIds = new Set((visibleNodes ?? []).map((node) => node.id));

  return {
    ...response,
    outline:
      response.outline === undefined
        ? undefined
        : {
            ancestors: response.outline.ancestors.filter((entry) => isVisible(entry.record)),
            siblings: response.outline.siblings.filter((entry) => isVisible(entry.record)),
            children: response.outline.children.filter((entry) => isVisible(entry.record)),
          },
    temporal:
      response.temporal === undefined
        ? undefined
        : {
            before: response.temporal.before.filter((entry) => isVisible(entry.record)),
            after: response.temporal.after.filter((entry) => isVisible(entry.record)),
          },
    links:
      response.links === undefined
        ? undefined
        : {
            outgoing: response.links.outgoing.filter((entry) => isVisible(entry.to.record)),
            incoming: response.links.incoming.filter((entry) => isVisible(entry.from.record)),
            subgraph:
              response.links.subgraph === undefined || visibleNodes === undefined
                ? undefined
                : {
                    nodes: visibleNodes,
                    edges: response.links.subgraph.edges.filter(
                      (edge) =>
                        visibleNodeIds.has(edge.fromRecordId) &&
                        visibleNodeIds.has(edge.toRecordId),
                    ),
                  },
          },
  };
};

const setVisibilityEntry = (
  entries: Readonly<Record<string, { readonly remote: boolean }>>,
  key: string,
  remote: boolean,
): Record<string, { remote: boolean }> => {
  const remaining = Object.fromEntries(
    Object.entries(entries).filter(([entryKey]) => entryKey !== key),
  );

  return remote
    ? remaining
    : {
        ...remaining,
        [key]: {
          remote: false,
        },
      };
};

const listLocalOnlyKeys = (
  entries: Readonly<Record<string, { readonly remote: boolean }>>,
): readonly string[] =>
  Object.entries(entries)
    .filter(([, flag]) => !flag.remote)
    .map(([key]) => key)
    .sort();

const sortRecordKeys = <T>(entries: Readonly<Record<string, T>>): Record<string, T> =>
  Object.fromEntries(
    Object.entries(entries).sort(([left], [right]) => left.localeCompare(right)),
  );

const readOptionalFile = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (isMissingFileError(error)) {
      return undefined;
    }

    throw error;
  }
};

const readOptionalMtime = (path: string): number | undefined => {
  try {
    return statSync(path).mtimeMs;
  } catch (error) {
    if (isMissingFileError(error)) {
      return undefined;
    }

    throw error;
  }
};

const parseJson = (contents: string, path: string): unknown => {
  try {
    return JSON.parse(contents) as unknown;
  } catch (error) {
    throw new Error(
      `Remote exposure policy ${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

const isMissingFileError = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { readonly code?: unknown }).code === 'ENOENT';
