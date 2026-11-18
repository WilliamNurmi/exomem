import { strict as assert } from 'node:assert';
import test from 'node:test';

import { validateRoamExportShape } from '../ingestion/roam/validation';

void test('validateRoamExportShape accepts valid page+block hierarchy', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_1',
        title: 'Home',
        'edit-time': 1700000000000,
        children: [
          {
            uid: 'block_1',
            string: 'Hello',
            'edit-time': 1700000000001,
          },
        ],
      },
    ],
    'fixture.json',
  );

  assert.equal(pages.length, 1);
  assert.equal(pages[0].uid, 'page_1');
  assert.equal(pages[0].children?.length, 1);
});

void test('validateRoamExportShape accepts empty block string values', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_1',
        title: 'Home',
        'edit-time': 1700000000000,
        children: [
          {
            uid: 'block_empty',
            string: '',
            'edit-time': 1700000000001,
          },
        ],
      },
    ],
    'fixture.json',
  );

  assert.equal(pages.length, 1);
  assert.equal(pages[0].children?.[0].string, '');
});

void test('validateRoamExportShape rejects duplicate page uid', () => {
  assert.throws(() =>
    validateRoamExportShape(
      [
        {
          uid: 'dup',
          title: 'A',
          'edit-time': 1700000000000,
        },
        {
          uid: 'dup',
          title: 'B',
          'edit-time': 1700000000001,
        },
      ],
      'fixture.json',
    ),
  );
});

void test('validateRoamExportShape rejects page/block uid collisions', () => {
  assert.throws(() =>
    validateRoamExportShape(
      [
        {
          uid: 'same_uid',
          title: 'A',
          'edit-time': 1700000000000,
          children: [
            {
              uid: 'same_uid',
              string: 'collision',
              'edit-time': 1700000000000,
            },
          ],
        },
      ],
      'fixture.json',
    ),
  );
});

void test('validateRoamExportShape rejects invalid top-level payload', () => {
  assert.throws(() => validateRoamExportShape({} as unknown, 'fixture.json'));
});
