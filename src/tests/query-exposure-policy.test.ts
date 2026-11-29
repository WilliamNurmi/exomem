import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  capabilitiesInputSchema,
  listCollectionsInputSchema,
  listRecordsInputSchema,
  resolvePersonInputSchema,
  searchInputSchema,
} from '../mcp/schemas';
import { ExomemQueryServices, ExpandResponse } from '../query';
import { RecordSummary } from '../query/types';
import {
  createExposureScopedQueryServices,
  createRemoteExposurePolicyReader,
  EMPTY_REMOTE_EXPOSURE_POLICY,
  loadRemoteExposurePolicy,
  RecordNotVisibleError,
  serializeRemoteExposurePolicy,
  setCollectionRemoteVisibility,
  setSourceRemoteVisibility,
  toVisibilityExclusions,
} from '../query/exposure-policy';
import { formatDogfoodingEntry } from '../query/dogfooding';

import { createMcpStubServices } from './fixtures/mcp/mcp-stub-services';

const HIDDEN_COLLECTION_ID = '9a111111-1111-4111-8111-111111111111';

const withTemporaryDirectory = (run: (directory: string) => void): void => {
  const directory = mkdtempSync(join(tmpdir(), 'exomem-exposure-'));

  try {
    run(directory);
  } finally {
    rmSync(directory, {
      recursive: true,
      force: true,
    });
  }
};

void test('a missing policy file exposes everything', () => {
  withTemporaryDirectory((directory) => {
    const policy = loadRemoteExposurePolicy(join(directory, 'remote-exposure.json'));

    assert.deepEqual(policy, EMPTY_REMOTE_EXPOSURE_POLICY);
    assert.deepEqual(toVisibilityExclusions(policy), {
      sourceKeys: [],
      collectionIds: [],
    });
  });
});

void test('policy files are validated strictly', () => {
  withTemporaryDirectory((directory) => {
    const path = join(directory, 'remote-exposure.json');

    writeFileSync(path, JSON.stringify({ version: 1, sources: { roam: { remote: 'no' } } }));
    assert.throws(() => loadRemoteExposurePolicy(path), /sources\.roam\.remote/u);

    writeFileSync(path, JSON.stringify({ version: 1, collections: { 'not-a-uuid': { remote: false } } }));
    assert.throws(() => loadRemoteExposurePolicy(path), /collections/u);

    writeFileSync(path, JSON.stringify({ version: 1, presets: 'conservative' }));
    assert.throws(() => loadRemoteExposurePolicy(path), /presets/u);

    writeFileSync(path, '{');
    assert.throws(() => loadRemoteExposurePolicy(path), /not valid JSON/u);
  });
});

void test('setting visibility keeps only local-only entries, sorted', () => {
  const policy = setCollectionRemoteVisibility(
    setSourceRemoteVisibility(
      setSourceRemoteVisibility(EMPTY_REMOTE_EXPOSURE_POLICY, 'twitter', false),
      'recordings',
      false,
    ),
    HIDDEN_COLLECTION_ID,
    false,
  );

  assert.equal(
    serializeRemoteExposurePolicy(policy),
    `${JSON.stringify(
      {
        version: 1,
        sources: {
          recordings: { remote: false },
          twitter: { remote: false },
        },
        collections: {
          [HIDDEN_COLLECTION_ID]: { remote: false },
        },
      },
      null,
      2,
    )}\n`,
  );

  const restored = setSourceRemoteVisibility(policy, 'twitter', true);

  assert.deepEqual(toVisibilityExclusions(restored), {
    sourceKeys: ['recordings'],
    collectionIds: [HIDDEN_COLLECTION_ID],
  });
});

void test('the policy reader picks up edits without a restart', () => {
  withTemporaryDirectory((directory) => {
    const path = join(directory, 'remote-exposure.json');
    const read = createRemoteExposurePolicyReader(path);

    assert.deepEqual(read(), EMPTY_REMOTE_EXPOSURE_POLICY);

    writeFileSync(path, serializeRemoteExposurePolicy(setSourceRemoteVisibility(EMPTY_REMOTE_EXPOSURE_POLICY, 'roam', false)));
    utimesSync(path, new Date('2026-01-01T00:00:00Z'), new Date('2026-01-01T00:00:00Z'));
    assert.deepEqual(toVisibilityExclusions(read()).sourceKeys, ['roam']);

    writeFileSync(path, serializeRemoteExposurePolicy(EMPTY_REMOTE_EXPOSURE_POLICY));
    utimesSync(path, new Date('2026-01-02T00:00:00Z'), new Date('2026-01-02T00:00:00Z'));
    assert.deepEqual(toVisibilityExclusions(read()).sourceKeys, []);

    writeFileSync(path, '{"version":2}');
    utimesSync(path, new Date('2026-01-03T00:00:00Z'), new Date('2026-01-03T00:00:00Z'));
    assert.throws(() => read());
  });
});

void test('public tool input schemas never accept visibility exclusions', () => {
  const exclude = {
    sourceKeys: ['roam'],
  };

  assert.equal(searchInputSchema.safeParse({ query: 'x', filter: { exclude } }).success, false);
  assert.equal(listRecordsInputSchema.safeParse({ filter: { exclude } }).success, false);
  assert.equal(listCollectionsInputSchema.safeParse({ filter: { exclude } }).success, false);
  assert.equal(resolvePersonInputSchema.safeParse({ query: 'x', exclude }).success, false);
  assert.equal(capabilitiesInputSchema.safeParse({ exclude }).success, false);
});

const summary = (id: string, sourceKey: string, collectionId?: string): RecordSummary => ({
  id,
  sourceKey,
  collectionId,
  recordTypeKey: 'note_block',
  modality: 'TEXT',
});

const createRecordingServices = (): {
  readonly services: ExomemQueryServices;
  readonly requests: unknown[];
} => {
  const stub = createMcpStubServices();
  const requests: unknown[] = [];
  const expandResponse: ExpandResponse = {
    focus: {
      record: summary('focus', 'roam'),
    },
    outline: {
      ancestors: [{ record: summary('a-visible', 'roam') }],
      siblings: [{ record: summary('s-hidden', 'roam', HIDDEN_COLLECTION_ID) }],
      children: [{ record: summary('c-hidden', 'recordings') }],
    },
    temporal: {
      before: [{ record: summary('t-hidden', 'recordings') }],
      after: [{ record: summary('t-visible', 'roam') }],
    },
    links: {
      outgoing: [{ relationTypeKey: 'ref_block', to: { record: summary('o-hidden', 'recordings') } }],
      incoming: [{ relationTypeKey: 'ref_page', from: { record: summary('i-visible', 'roam') } }],
      subgraph: {
        nodes: [summary('focus', 'roam'), summary('n-hidden', 'recordings'), summary('n-visible', 'roam')],
        edges: [
          { fromRecordId: 'focus', toRecordId: 'n-hidden', relationTypeKey: 'ref_block' },
          { fromRecordId: 'focus', toRecordId: 'n-visible', relationTypeKey: 'ref_block' },
        ],
      },
    },
  };

  return {
    requests,
    services: {
      ...stub,
      search: (request) => {
        requests.push(request);
        return stub.search(request);
      },
      listRecords: (request) => {
        requests.push(request);
        return stub.listRecords(request);
      },
      listCollections: (request) => {
        requests.push(request);
        return stub.listCollections(request);
      },
      resolvePerson: (request) => {
        requests.push(request);
        return stub.resolvePerson(request);
      },
      capabilities: (request) => {
        requests.push(request);
        return stub.capabilities(request);
      },
      get: (request) => {
        requests.push(request);
        return stub.get(request);
      },
      expand: () => Promise.resolve(expandResponse),
    },
  };
};

void test('scoped services inject exclusions and filter get/expand results', async () => {
  const recording = createRecordingServices();
  const policy = setCollectionRemoteVisibility(
    setSourceRemoteVisibility(EMPTY_REMOTE_EXPOSURE_POLICY, 'recordings', false),
    HIDDEN_COLLECTION_ID,
    false,
  );
  const scoped = createExposureScopedQueryServices(recording.services, {
    policy,
    channel: 'relay',
  });
  const exclude = {
    sourceKeys: ['recordings'],
    collectionIds: [HIDDEN_COLLECTION_ID],
  };

  await scoped.search({ query: 'x', filter: { sourceKeys: ['roam'] } });
  await scoped.listRecords({});
  await scoped.listCollections({ query: 'x' });
  await scoped.resolvePerson({ query: 'x' });

  const capabilities = await scoped.capabilities({});

  assert.deepEqual(recording.requests, [
    { query: 'x', filter: { sourceKeys: ['roam'], exclude } },
    { filter: { exclude } },
    { query: 'x', filter: { exclude } },
    { query: 'x', exclude },
    { exclude },
  ]);
  assert.equal(capabilities.feedback.dogfoodingLogPath, undefined);
  assert.equal(capabilities.access.remoteExposurePolicy, 'applied');

  const metadataRequest = { target: { ref: { id: 'focus' } }, include: { metadata: true } };
  await scoped.get(metadataRequest);
  assert.deepEqual(recording.requests[recording.requests.length - 1], { ...metadataRequest, exclude });

  const expanded = await scoped.expand({ ref: { id: 'focus' } });

  assert.deepEqual(expanded.outline?.ancestors.map((entry) => entry.record.id), ['a-visible']);
  assert.deepEqual(expanded.outline.siblings, []);
  assert.deepEqual(expanded.outline.children, []);
  assert.deepEqual(expanded.temporal?.before, []);
  assert.deepEqual(expanded.temporal.after.map((entry) => entry.record.id), ['t-visible']);
  assert.deepEqual(expanded.links?.outgoing, []);
  assert.deepEqual(expanded.links.incoming.map((entry) => entry.from.record.id), ['i-visible']);
  assert.deepEqual(expanded.links.subgraph?.nodes.map((node) => node.id), ['focus', 'n-visible']);
  assert.deepEqual(expanded.links.subgraph.edges.map((edge) => edge.toRecordId), ['n-visible']);

  const hiddenGet = createExposureScopedQueryServices(
    recording.services,
    {
      policy: setSourceRemoteVisibility(EMPTY_REMOTE_EXPOSURE_POLICY, 'roam', false),
      channel: 'relay',
    },
  );

  await assert.rejects(() => hiddenGet.get({ target: { ref: { id: 'x' } } }), RecordNotVisibleError);
  await assert.rejects(() => hiddenGet.expand({ ref: { id: 'focus' } }), RecordNotVisibleError);
});

void test('an empty policy passes requests through unchanged', async () => {
  const recording = createRecordingServices();
  const scoped = createExposureScopedQueryServices(recording.services, {
    policy: EMPTY_REMOTE_EXPOSURE_POLICY,
    channel: 'direct',
  });
  const request = { query: 'x' };

  await scoped.search(request);

  assert.equal(recording.requests[0], request);

  const capabilities = await scoped.capabilities({});

  assert.equal(capabilities.feedback.dogfoodingLogPath, '/stub/docs/dogfooding-log.md');
  assert.deepEqual(capabilities.access, {
    channel: 'direct',
    remoteExposurePolicy: 'applied',
  });
});

void test('feedback entries are single-line and bounded', () => {
  const line = formatDogfoodingEntry({
    date: new Date('2026-11-01T12:00:00Z'),
    kind: 'bug',
    area: 'get\npaging',
    finding: `${'x'.repeat(600)}\u0007`,
    context: 'via log_feedback, relay',
  });

  assert.match(line, /^- 2026-11-01 \[bug\] get paging — x+… \(via log_feedback, relay\)$/u);
  assert.ok(line.length < 700);
});
