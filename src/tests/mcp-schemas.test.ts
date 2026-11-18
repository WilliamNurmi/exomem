import { strict as assert } from 'node:assert';
import test from 'node:test';

import { expandInputSchema, searchInputSchema } from '../mcp/schemas';

void test('search input rejects misplaced top-level filter keys instead of stripping them', () => {
  const result = searchInputSchema.safeParse({
    query: 'meditation',
    recordTypeKeys: ['note_block'],
  });

  assert.equal(result.success, false);
});

void test('search input rejects unknown keys nested inside filter', () => {
  const result = searchInputSchema.safeParse({
    query: 'meditation',
    filter: {
      recordTypeKey: ['note_block'],
    },
  });

  assert.equal(result.success, false);
});

void test('search input accepts a correctly nested filter', () => {
  const result = searchInputSchema.safeParse({
    query: 'meditation',
    filter: {
      recordTypeKeys: ['note_block'],
      occurredAt: {
        gte: '2026-01-01',
      },
    },
  });

  assert.equal(result.success, true);
});

void test('expand input rejects unknown option blocks', () => {
  const result = expandInputSchema.safeParse({
    ref: {
      id: '11111111-1111-4111-8111-111111111111',
    },
    snippets: true,
  });

  assert.equal(result.success, false);
});
