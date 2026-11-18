import { strict as assert } from 'node:assert';
import test from 'node:test';

import { parseRoamGraph } from '../ingestion/roam/parse';
import { validateRoamExportShape } from '../ingestion/roam/validation';

void test('parseRoamGraph applies global block limit in pre-order traversal', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_1',
        title: 'Home',
        'edit-time': 1700000000000,
        children: [
          {
            uid: 'b1',
            string: 'Parent block',
            'edit-time': 1700000000001,
            children: [
              {
                uid: 'b1_child',
                string: 'Nested child',
                'edit-time': 1700000000002,
              },
            ],
          },
          {
            uid: 'b2',
            string: 'Sibling block',
            'edit-time': 1700000000003,
          },
        ],
      },
    ],
    'fixture.json',
  );

  const parsed = parseRoamGraph(pages, {
    blockLimit: 2,
  });

  assert.deepEqual(
    parsed.blocks.map((block) => block.uid),
    ['b1', 'b1_child'],
  );
  assert.deepEqual(parsed.pages[0].topLevelBlockUids, ['b1']);
  assert.ok(parsed.warnings.some((warning) => warning.code === 'block_limit_applied'));
});

void test('parseRoamGraph skips syntax parsing for out-of-limit blocks', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_1',
        title: 'Home',
        'edit-time': 1700000000100,
        children: [
          {
            uid: 'b1',
            string: 'First block',
            'edit-time': 1700000000101,
          },
          {
            uid: 'b2',
            string: '{{embed: [[Variant A]] trailing}}',
            'edit-time': 1700000000102,
          },
          {
            uid: 'b3',
            string: '{{embed: [[Variant B]] trailing}}',
            'edit-time': 1700000000103,
          },
        ],
      },
    ],
    'fixture.json',
  );

  const parsed = parseRoamGraph(pages, {
    blockLimit: 2,
  });
  const variantWarningBlockUids = parsed.warnings
    .filter((warning) => warning.code === 'page_embed_variant')
    .map((warning) => warning.context?.blockUid)
    .filter((blockUid): blockUid is string => typeof blockUid === 'string');

  assert.deepEqual(
    parsed.blocks.map((block) => block.uid),
    ['b1', 'b2'],
  );
  assert.deepEqual(variantWarningBlockUids, ['b2']);
});
