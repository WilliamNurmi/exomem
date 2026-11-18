import { ContentModality, PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createListRecordsService } from '../query/list-records-service';

const RECORD_BLOCK_ID = '11111111-1111-4111-8111-111111111111';
const RECORD_PAGE_ID = '22222222-2222-4222-8222-222222222222';

void test('list records snippet query scopes chunk type per record and requested view', async () => {
  const queryCalls: unknown[][] = [];
  const prisma = {
    $queryRawUnsafe: (...args: readonly unknown[]) => {
      const callCount = queryCalls.push([...args]);

      if (callCount === 1) {
        return Promise.resolve([
          {
            id: RECORD_BLOCK_ID,
            sourceKey: 'roam',
            collectionId: null,
            recordTypeKey: 'note_block',
            modality: 'TEXT' as ContentModality,
            occurredAt: new Date('2025-01-01T10:00:00.000Z'),
            externalId: null,
            title: null,
            bodyText: null,
            recordVersionId: '31111111-1111-4111-8111-111111111111',
          },
          {
            id: RECORD_PAGE_ID,
            sourceKey: 'roam',
            collectionId: null,
            recordTypeKey: 'note_page',
            modality: 'TEXT' as ContentModality,
            occurredAt: new Date('2025-01-01T10:01:00.000Z'),
            externalId: null,
            title: null,
            bodyText: null,
            recordVersionId: '32222222-2222-4222-8222-222222222222',
          },
        ]);
      }

      if (callCount === 2) {
        return Promise.resolve([
          {
            recordId: RECORD_BLOCK_ID,
            snippet: 'Block rendered snippet',
          },
          {
            recordId: RECORD_PAGE_ID,
            snippet: 'Page rendered snippet',
          },
        ]);
      }

      return Promise.resolve([]);
    },
  } as unknown as PrismaClient;
  const service = createListRecordsService({
    prisma,
  });
  const response = await service({
    includeSnippets: true,
    textView: 'rendered',
    limit: 10,
  });

  assert.equal(response.records.length, 2);
  assert.equal(response.records[0]?.snippet, 'Block rendered snippet');
  assert.equal(response.records[1]?.snippet, 'Page rendered snippet');

  assert.equal(queryCalls.length, 2);
  const snippetSql = String(queryCalls[1]?.[0] ?? '');
  const snippetParams = (queryCalls[1] ?? []).slice(1);

  assert.match(snippetSql, /UNNEST\(\$2::uuid\[\], \$3::uuid\[\], \$4::text\[\], \$5::text\[\]\)/u);
  assert.match(snippetSql, /COUNT\(\*\) OVER \(\s*PARTITION BY st\.record_id, tc\.profile_key/u);
  assert.match(snippetSql, /ORDER BY "recordId", "profileChunkCount" DESC, "profileKey" ASC/u);
  assert.deepEqual(snippetParams[0], [RECORD_BLOCK_ID, RECORD_PAGE_ID]);
  assert.deepEqual(snippetParams[1], [RECORD_BLOCK_ID, RECORD_PAGE_ID]);
  assert.deepEqual(snippetParams[2], [
    '31111111-1111-4111-8111-111111111111',
    '32222222-2222-4222-8222-222222222222',
  ]);
  assert.deepEqual(snippetParams[3], ['block_rendered', 'page_rendered_section']);
  assert.deepEqual(snippetParams[4], ['', '']);
});
