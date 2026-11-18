import { PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createCapabilitiesService } from '../query/capabilities-service';
import {
  activeRecordWhere,
  activeRelationEndpointWhere,
} from '../query/soft-delete';

void test('capabilities service scopes record/relation discovery and hides internals by default', async () => {
  const captured = {
    recordFindManyInput: undefined as
      | {
          readonly where?: unknown;
          readonly distinct?: readonly string[];
        }
      | undefined,
    relationFindManyInput: undefined as
      | {
          readonly where?: unknown;
          readonly distinct?: readonly string[];
        }
      | undefined,
    chunkTypesSql: '',
  };
  const prisma = {
    source: {
      findMany: () => Promise.resolve([]),
    },
    record: {
      findMany: (input: {
        readonly where?: unknown;
        readonly distinct?: readonly string[];
      }) => {
        captured.recordFindManyInput = input;
        return Promise.resolve([]);
      },
    },
    recordRelation: {
      findMany: (input: {
        readonly where?: unknown;
        readonly distinct?: readonly string[];
      }) => {
        captured.relationFindManyInput = input;
        return Promise.resolve([]);
      },
    },
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      captured.chunkTypesSql = String(args[0] ?? '');
      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createCapabilitiesService({
    prisma,
    serverVersion: 'test-server-version',
  });

  const response = await service({});
  const recordWhere = activeRecordWhere();
  const relationEndpointWhere = activeRelationEndpointWhere();

  assert.equal(response.service.name, 'exomem');
  assert.match(response.service.description, /personal-memory retrieval/u);
  assert.equal(
    response.service.aliasNote,
    'about and capabilities are the same tool and return identical payloads',
  );
  assert.ok(captured.recordFindManyInput !== undefined);
  assert.deepEqual(captured.recordFindManyInput.distinct, ['recordTypeKey']);
  assert.deepEqual(captured.recordFindManyInput.where, recordWhere);
  assert.ok(captured.relationFindManyInput !== undefined);
  assert.deepEqual(captured.relationFindManyInput.distinct, ['relationTypeKey']);
  assert.deepEqual(captured.relationFindManyInput.where, {
    fromRecord: {
      is: relationEndpointWhere,
    },
    toRecord: {
      is: relationEndpointWhere,
    },
  });
  assert.equal(captured.chunkTypesSql, '');
  assert.equal(response.internals, undefined);
  assert.equal(response.defaults.get.textView, 'agent');
  assert.equal(response.defaults.get.format, 'markdown');
  assert.equal(response.defaults.search.maxTopK, 100);
  assert.match(
    response.defaults.search.queryInstructionGuide.pattern,
    /Retrieve <target match or relation> from <search space>/u,
  );
  assert.ok(response.defaults.search.queryInstructionGuide.examples.length > 0);
  assert.match(
    response.defaults.search.scoring.semantic.formula,
    /1 \/ \(1 \+ cosineDistance/u,
  );
  assert.match(response.defaults.search.scoring.semantic.observedBands, /0\.74/u);
  assert.match(response.defaults.search.scoring.semantic.noRealHitHint, /probable miss/u);
  assert.match(response.feedback.dogfoodingLogPath ?? '', /docs\/dogfooding-log\.md$/u);
  assert.equal(response.feedback.tool, 'log_feedback');
  assert.deepEqual(response.access, {
    channel: 'direct',
    remoteExposurePolicy: 'not_applied',
  });
  assert.match(response.feedback.note, /dogfooding log/u);
  assert.deepEqual(response.recordTypeKeys, []);
});

void test('capabilities service includes internals when requested', async () => {
  const captured = {
    chunkTypesSql: '',
  };
  const prisma = {
    source: {
      findMany: () => Promise.resolve([]),
    },
    record: {
      findMany: () => Promise.resolve([]),
    },
    recordRelation: {
      findMany: () => Promise.resolve([]),
    },
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      captured.chunkTypesSql = String(args[0] ?? '');
      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createCapabilitiesService({
    prisma,
    serverVersion: 'test-server-version',
  });

  const response = await service({
    includeInternals: true,
  });

  assert.match(captured.chunkTypesSql, /JOIN record_versions rv/u);
  assert.match(captured.chunkTypesSql, /JOIN active_records r/u);
  assert.match(captured.chunkTypesSql, /r\.current_version_id = rv\.id/u);
  assert.ok(response.internals !== undefined);
});
