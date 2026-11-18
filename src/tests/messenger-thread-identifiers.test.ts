import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  extractMessengerThreadExternalIdFromThreadPath,
  extractMessengerThreadSlugFromThreadPath,
} from '../ingestion/facebook-messenger/thread-identifiers';

void test('extractMessengerThreadExternalIdFromThreadPath reads numeric suffix ids', () => {
  assert.equal(
    extractMessengerThreadExternalIdFromThreadPath(
      'inbox/alexexample_10000000000201',
    ),
    '10000000000201',
  );
});

void test('extractMessengerThreadExternalIdFromThreadPath supports numeric-only slugs', () => {
  assert.equal(
    extractMessengerThreadExternalIdFromThreadPath('inbox/10000000000202'),
    '10000000000202',
  );
});

void test('extractMessengerThreadSlugFromThreadPath returns final path segment', () => {
  assert.equal(
    extractMessengerThreadSlugFromThreadPath(
      'e2ee_cutover/weekendhikers_10000000000203',
    ),
    'weekendhikers_10000000000203',
  );
});

void test('extractMessengerThreadExternalIdFromThreadPath rejects non-numeric thread slugs', () => {
  assert.throws(() =>
    extractMessengerThreadExternalIdFromThreadPath('inbox/thread_without_id'),
  );
});
