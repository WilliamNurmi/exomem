import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

import { createMcpHttpApp } from '../mcp/http-server';
import { createExomemQueryServices } from '../query';
import {
  createRemoteExposurePolicyReader,
  EMPTY_REMOTE_EXPOSURE_POLICY,
  serializeRemoteExposurePolicy,
  setCollectionRemoteVisibility,
  setSourceRemoteVisibility,
} from '../query/exposure-policy';

import {
  COLLECTION_THREAD_ID,
  PERSON_ALEX_ID,
  PERSON_JORDAN_ID,
  RECORD_PAGE_ID,
  RECORD_TRANSCRIPT_ID,
  SOURCE_MESSENGER_KEY,
  SOURCE_ROAM_KEY,
  createFixtureVectorizationService,
  seedReadServicesFixture,
} from './fixtures/mcp/read-services-fixture';
import { createScratchDatabaseContext } from './support/scratch-database';

const TOKEN = 'exposure-integration-token-0123456789abcdef';
const scratchContext = createScratchDatabaseContext('exomem_test_exposure_policy');
const prisma = scratchContext.createClient();
const workDirectory = mkdtempSync(join(tmpdir(), 'exomem-exposure-it-'));
const policyPath = join(workDirectory, 'remote-exposure.json');
const runtime: {
  server?: Server;
  baseUrl?: string;
  closeApp?: () => Promise<void>;
} = {};

test.before(async () => {
  await scratchContext.provisionOrThrow();
  await seedReadServicesFixture(prisma);

  const app = createMcpHttpApp({
      services: createExomemQueryServices({
        prisma,
        serverVersion: '0.1.0-test',
        vectorizationService: createFixtureVectorizationService(),
      }),
      config: {
        host: '127.0.0.1',
        port: 0,
        token: TOKEN,
        policyChannels: ['relay'],
        demo: false,
        exposurePolicyPath: policyPath,
        feedbackLogPath: join(workDirectory, 'dogfooding-log.md'),
      },
      readExposurePolicy: createRemoteExposurePolicyReader(policyPath),
      serverVersion: '0.1.0-test',
      log: () => undefined,
  });
  const server = createServer(app.handleRequest);

  await new Promise<void>((resolveListen) => {
    server.listen(0, '127.0.0.1', () => {
      resolveListen();
    });
  });
  runtime.server = server;
  runtime.closeApp = app.close;
  runtime.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

test.after(async () => {
  await new Promise<void>((resolveClose) => {
    if (runtime.server === undefined) {
      resolveClose();
      return;
    }

    runtime.server.close(() => {
      resolveClose();
    });
  });
  await runtime.closeApp?.();
  await prisma.$disconnect();
  await scratchContext.drop();
  rmSync(workDirectory, {
    recursive: true,
    force: true,
  });
});

interface Observation {
  readonly sources: readonly string[];
  readonly recordTypeKeys: readonly string[];
  readonly searchSourceKeys: readonly string[];
  readonly messengerRecordCount: number;
  readonly collectionIds: readonly string[];
  readonly people: readonly {
    readonly id: string;
    readonly identitySources: readonly string[];
  }[];
  readonly transcriptGet: 'ok' | 'not_visible';
  readonly transcriptResource: 'ok' | 'error';
  readonly pageExpand: 'ok' | 'not_visible';
}

const writePolicy = (contents: string | undefined): void => {
  rmSync(policyPath, {
    force: true,
  });

  if (contents !== undefined) {
    writeFileSync(policyPath, contents);
  }
};

const callJson = async (
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{ readonly isError: boolean; readonly data: Record<string, unknown> }> => {
  const result = (await client.callTool({
    name,
    arguments: args,
  })) as {
    readonly isError?: boolean;
    readonly structuredContent?: Record<string, unknown>;
    readonly content: readonly { readonly text?: string }[];
  };

  return {
    isError: result.isError === true,
    data: result.structuredContent ?? {
      text: result.content.map((block) => block.text ?? '').join('\n'),
    },
  };
};

const observe = async (channel: 'direct' | 'relay'): Promise<Observation> => {
  const client = new Client({
    name: 'exposure-integration',
    version: '0.1.0',
  });

  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${runtime.baseUrl ?? ''}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          ...(channel === 'relay' ? { 'X-Exomem-Channel': 'relay' } : {}),
        },
      },
    }),
  );

  try {
    const capabilities = (await callJson(client, 'capabilities', {})).data as {
      readonly sources: readonly { readonly sourceKey: string }[];
      readonly recordTypeKeys: readonly string[];
    };
    const search = (await callJson(client, 'search', {
      query: 'main ideas',
      mode: 'semantic',
      topK: 20,
    })).data as {
      readonly hits: readonly { readonly record: { readonly sourceKey: string } }[];
    };
    const messengerRecords = (await callJson(client, 'list_records', {
      filter: {
        sourceKeys: [SOURCE_MESSENGER_KEY],
      },
      limit: 50,
    })).data as {
      readonly records: readonly unknown[];
    };
    const collections = (await callJson(client, 'list_collections', {
      limit: 50,
    })).data as {
      readonly collections: readonly { readonly id: string }[];
    };
    const people = [
      ...((await callJson(client, 'resolve_person', { query: 'Alex' })).data as {
        readonly matches: readonly { readonly person: { readonly id: string }; readonly identities: readonly { readonly sourceKey: string }[] }[];
      }).matches,
      ...((await callJson(client, 'resolve_person', { query: 'Jordan' })).data as {
        readonly matches: readonly { readonly person: { readonly id: string }; readonly identities: readonly { readonly sourceKey: string }[] }[];
      }).matches,
    ];
    const transcriptGet = await callJson(client, 'get', {
      target: {
        ref: {
          id: RECORD_TRANSCRIPT_ID,
        },
      },
    });
    const pageExpand = await callJson(client, 'expand', {
      ref: {
        id: RECORD_PAGE_ID,
      },
    });
    const transcriptResource = await client
      .readResource({
        uri: `exomem://record/${RECORD_TRANSCRIPT_ID}?view=agent&version=current`,
      })
      .then(() => 'ok' as const)
      .catch(() => 'error' as const);

    return {
      sources: capabilities.sources.map((source) => source.sourceKey).sort(),
      recordTypeKeys: [...capabilities.recordTypeKeys].sort(),
      searchSourceKeys: Array.from(new Set(search.hits.map((hit) => hit.record.sourceKey))).sort(),
      messengerRecordCount: messengerRecords.records.length,
      collectionIds: collections.collections.map((collection) => collection.id).sort(),
      people: people
        .map((match) => ({
          id: match.person.id,
          identitySources: match.identities.map((identity) => identity.sourceKey).sort(),
        }))
        .sort((left, right) => left.id.localeCompare(right.id)),
      transcriptGet: transcriptGet.isError ? 'not_visible' : 'ok',
      transcriptResource,
      pageExpand: pageExpand.isError ? 'not_visible' : 'ok',
    };
  } finally {
    await client.close();
  }
};

void test('without a policy file the relay sees exactly what direct sees', async () => {
  writePolicy(undefined);

  const direct = await observe('direct');
  const relay = await observe('relay');

  assert.deepEqual(relay, direct);
  assert.deepEqual(direct.sources, [SOURCE_MESSENGER_KEY, SOURCE_ROAM_KEY]);
  assert.deepEqual(direct.searchSourceKeys, [SOURCE_MESSENGER_KEY, SOURCE_ROAM_KEY]);
  assert.ok(direct.messengerRecordCount > 0);
  assert.ok(direct.collectionIds.includes(COLLECTION_THREAD_ID));
  assert.equal(direct.transcriptGet, 'ok');
});

void test('a local-only source never reaches the relay but stays visible directly', async () => {
  writePolicy(
    serializeRemoteExposurePolicy(
      setSourceRemoteVisibility(EMPTY_REMOTE_EXPOSURE_POLICY, SOURCE_MESSENGER_KEY, false),
    ),
  );

  const direct = await observe('direct');
  const relay = await observe('relay');

  assert.deepEqual(direct.sources, [SOURCE_MESSENGER_KEY, SOURCE_ROAM_KEY]);
  assert.deepEqual(relay.sources, [SOURCE_ROAM_KEY]);
  assert.ok(relay.recordTypeKeys.every((key) => !key.startsWith('messenger_')));
  assert.ok(direct.recordTypeKeys.some((key) => key.startsWith('messenger_')));
  assert.deepEqual(relay.searchSourceKeys, [SOURCE_ROAM_KEY]);
  assert.equal(relay.messengerRecordCount, 0);
  assert.ok(direct.messengerRecordCount > 0);
  assert.ok(!relay.collectionIds.includes(COLLECTION_THREAD_ID));
  assert.ok(direct.collectionIds.includes(COLLECTION_THREAD_ID));
  assert.deepEqual(relay.people, [
    {
      id: PERSON_ALEX_ID,
      identitySources: [],
    },
  ]);
  assert.ok(direct.people.some((person) => person.id === PERSON_JORDAN_ID));
  assert.equal(relay.transcriptGet, 'not_visible');
  assert.equal(relay.transcriptResource, 'error');
  assert.equal(direct.transcriptGet, 'ok');
  assert.equal(direct.transcriptResource, 'ok');
  assert.equal(relay.pageExpand, 'ok');
});

void test('a local-only collection is hidden from the relay', async () => {
  writePolicy(
    serializeRemoteExposurePolicy(
      setCollectionRemoteVisibility(EMPTY_REMOTE_EXPOSURE_POLICY, COLLECTION_THREAD_ID, false),
    ),
  );

  const relay = await observe('relay');

  assert.deepEqual(relay.sources, [SOURCE_MESSENGER_KEY, SOURCE_ROAM_KEY]);
  assert.deepEqual(relay.searchSourceKeys, [SOURCE_ROAM_KEY]);
  assert.equal(relay.messengerRecordCount, 0);
  assert.ok(!relay.collectionIds.includes(COLLECTION_THREAD_ID));
  assert.equal(relay.transcriptGet, 'not_visible');
});
