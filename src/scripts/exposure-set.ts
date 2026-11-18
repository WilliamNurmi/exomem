import { PrismaClient } from '@prisma/client';

import { parseCliArgs, readBooleanArg } from '../ingestion/core/cli';
import { readMcpHttpConfigExposurePath } from '../mcp/http-config';
import {
  listLocalOnlyCollectionIds,
  listLocalOnlySourceKeys,
  loadRemoteExposurePolicy,
  RemoteExposurePolicy,
  saveRemoteExposurePolicy,
  setCollectionRemoteVisibility,
  setSourceRemoteVisibility,
} from '../query/exposure-policy';
import { activeCollectionWhere, activeSourceWhere } from '../query/soft-delete';

const USAGE = [
  'Usage:',
  '  pnpm exposure:show',
  '  pnpm exposure:set <sourceKey|collectionId> --local-only   hide it from the exomem.io relay',
  '  pnpm exposure:set <sourceKey|collectionId> --remote       make it visible again (the default)',
  '',
  'Everything is visible remotely unless marked local-only here. Direct installs on this',
  'machine (stdio, local HTTP) still see local-only data unless EXOMEM_MCP_POLICY_CHANNELS',
  'includes direct.',
].join('\n');

type ExposureTarget =
  | {
      readonly kind: 'source';
      readonly key: string;
      readonly label: string;
    }
  | {
      readonly kind: 'collection';
      readonly key: string;
      readonly label: string;
    };

const main = async (): Promise<void> => {
  const argv = process.argv.slice(2);
  const args = parseCliArgs(argv);
  const positional = argv.filter((arg) => !arg.startsWith('--'));
  const policyPath = readMcpHttpConfigExposurePath();
  const prisma = new PrismaClient();

  try {
    if (args.has('help')) {
      process.stdout.write(`${USAGE}\n`);
      return;
    }

    if (args.has('show') || positional.length === 0) {
      await showPolicy(prisma, loadRemoteExposurePolicy(policyPath), policyPath);
      return;
    }

    const remote = resolveRequestedVisibility(args);
    const target = await resolveTarget(prisma, positional[0]);
    const current = loadRemoteExposurePolicy(policyPath);
    const next =
      target.kind === 'source'
        ? setSourceRemoteVisibility(current, target.key, remote)
        : setCollectionRemoteVisibility(current, target.key, remote);

    saveRemoteExposurePolicy(next, policyPath);
    process.stdout.write(
      `${target.kind} ${target.label} is now ${remote ? 'visible remotely' : 'local-only (hidden from the exomem.io relay)'}. Saved ${policyPath}; a running pnpm mcp:http picks it up on the next request.\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
};

const resolveRequestedVisibility = (args: Map<string, string | boolean>): boolean => {
  const localOnly = readBooleanArg(args, 'local-only');
  const remote = readBooleanArg(args, 'remote');

  if (localOnly === remote) {
    throw new Error(`Pass exactly one of --local-only or --remote.\n\n${USAGE}`);
  }

  return remote;
};

const resolveTarget = async (prisma: PrismaClient, value: string): Promise<ExposureTarget> => {
  const source = await prisma.source.findFirst({
    where: {
      ...activeSourceWhere(),
      key: value,
    },
    select: {
      key: true,
      name: true,
    },
  });

  if (source !== null) {
    return {
      kind: 'source',
      key: source.key,
      label: `"${source.key}" (${source.name})`,
    };
  }

  const collection = isUuid(value)
    ? await prisma.collection.findFirst({
        where: {
          ...activeCollectionWhere(),
          id: value,
        },
        select: {
          id: true,
          title: true,
          source: {
            select: {
              key: true,
            },
          },
        },
      })
    : null;

  if (collection !== null) {
    return {
      kind: 'collection',
      key: collection.id,
      label: `${collection.id} (${collection.source.key}: ${collection.title ?? 'untitled'})`,
    };
  }

  const sourceKeys = await prisma.source.findMany({
    where: activeSourceWhere(),
    select: {
      key: true,
    },
    orderBy: {
      key: 'asc',
    },
  });

  throw new Error(
    `"${value}" is neither an ingested source key nor a collection id. Source keys: ${sourceKeys.map((row) => row.key).join(', ') || '(none ingested yet)'}. Find collection ids with the list_collections tool.`,
  );
};

const showPolicy = async (
  prisma: PrismaClient,
  policy: RemoteExposurePolicy,
  policyPath: string,
): Promise<void> => {
  const localOnlySources = listLocalOnlySourceKeys(policy);
  const localOnlyCollections = listLocalOnlyCollectionIds(policy);
  const collectionRows = await prisma.collection.findMany({
    where: {
      id: {
        in: [...localOnlyCollections],
      },
    },
    select: {
      id: true,
      title: true,
    },
  });
  const titles = new Map(collectionRows.map((row) => [row.id, row.title ?? 'untitled']));

  process.stdout.write(
    [
      `Remote exposure policy: ${policyPath}`,
      localOnlySources.length === 0 && localOnlyCollections.length === 0
        ? 'Everything ingested is visible through the exomem.io relay.'
        : 'Hidden from the exomem.io relay (local-only):',
      ...localOnlySources.map((key) => `  source ${key}`),
      ...localOnlyCollections.map((id) => `  collection ${id} (${titles.get(id) ?? 'not found'})`),
      '',
    ].join('\n'),
  );
};

const isUuid = (value: string): boolean =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value);

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
