import { strict as assert } from 'node:assert';
import test from 'node:test';

import { selectScopedThreadsForIngestion } from '../ingestion/facebook-messenger/ingester';

const participants = (names: readonly string[]) =>
  names.map((name) => ({ name }));

void test('selectScopedThreadsForIngestion keeps inbox + e2ee_cutover threads', () => {
  const input = [
    { threadPath: 'inbox/a', participants: participants(['me', 'friend']) },
    { threadPath: 'archived_threads/b', participants: participants(['me', 'friend']) },
    { threadPath: 'filtered_threads/c', participants: participants(['me', 'friend']) },
    { threadPath: 'e2ee_cutover/dm_a', participants: participants(['me', 'friend']) },
    { threadPath: 'inbox/d', participants: participants(['me', 'friend']) },
  ];

  const selected = selectScopedThreadsForIngestion(input, undefined, undefined, undefined);

  assert.deepEqual(selected.map((thread) => thread.threadPath), [
    'inbox/a',
    'e2ee_cutover/dm_a',
    'inbox/d',
  ]);
});

void test('selectScopedThreadsForIngestion applies prefix and limit on scoped subset', () => {
  const input = [
    { threadPath: 'inbox/team_alpha', participants: participants(['me', 'friend']) },
    { threadPath: 'inbox/team_beta', participants: participants(['me', 'friend']) },
    { threadPath: 'inbox/team_gamma', participants: participants(['me', 'friend']) },
    {
      threadPath: 'e2ee_cutover/team_alpha',
      participants: participants(['me', 'friend']),
    },
  ];

  const selected = selectScopedThreadsForIngestion(input, 'inbox/team_', undefined, 2);

  assert.deepEqual(selected.map((thread) => thread.threadPath), [
    'inbox/team_alpha',
    'inbox/team_beta',
  ]);
});

void test('selectScopedThreadsForIngestion applies start-at filter on scoped subset', () => {
  const input = [
    { threadPath: 'inbox/a', participants: participants(['me', 'friend']) },
    { threadPath: 'inbox/b', participants: participants(['me', 'friend']) },
    { threadPath: 'inbox/c', participants: participants(['me', 'friend']) },
    { threadPath: 'e2ee_cutover/dm_a', participants: participants(['me', 'friend']) },
  ];

  const selected = selectScopedThreadsForIngestion(input, undefined, 'inbox/b', undefined);

  assert.deepEqual(selected.map((thread) => thread.threadPath), [
    'inbox/b',
    'inbox/c',
  ]);
});

void test('selectScopedThreadsForIngestion rejects non-2p e2ee_cutover threads', () => {
  const input = [
    {
      threadPath: 'e2ee_cutover/not_a_dm',
      participants: participants(['me', 'friend', 'other']),
    },
  ];

  assert.throws(() =>
    selectScopedThreadsForIngestion(input, undefined, undefined, undefined),
  );
});
