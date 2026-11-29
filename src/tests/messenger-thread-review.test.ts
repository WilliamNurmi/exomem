import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { discoverMessengerArchive } from '../ingestion/facebook-messenger/archive';
import { selectScopedThreadsForIngestion } from '../ingestion/facebook-messenger/ingester';
import { reviewMessengerThreads } from '../ingestion/facebook-messenger/thread-review';
import { parseConversationFile } from '../ingestion/facebook-messenger/validation';

const owner = 'Robin Halden';
const contact = 'Maya Lindqvist';
const other = 'Jonas Berg';

void test('archive discovery counts ZIPs containing pages in the requested scope', async () => {
  const root = mkdtempSync(join(tmpdir(), 'exomem-messenger-'));
  const archive = (name: string, ...threads: string[]) => {
    const path = join(root, name + '.zip');
    execFileSync('python3', [
      '-c',
      `import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as archive:
    root = 'your_facebook_activity/messages/'
    for name in ['messaging_settings', 'your_chat_settings_on_web', 'information_about_your_devices', 'secret_conversations']:
        archive.writestr(root + name + '.json', '{}')
    for thread in sys.argv[2:]:
        archive.writestr(root + thread + '/message_1.json', '{}')`,
      path,
      ...threads,
    ]);
    return path;
  };
  try {
    const inbox = archive('inbox', 'inbox/10000000000101', 'message_requests/10000000000102');
    const archived = archive('archived', 'archived_threads/10000000000103');
    const defaultSelection = await discoverMessengerArchive(root);
    assert.equal(defaultSelection.archivePath, inbox);
    assert.equal(defaultSelection.messageJsonPaths.length, 1);
    assert.equal(
      (await discoverMessengerArchive(root, undefined, new Set(['10000000000103']))).archivePath,
      archived
    );
    await assert.rejects(discoverMessengerArchive(root, undefined, 'all'), /exactly one/u);
    assert.equal((await discoverMessengerArchive(root, inbox, 'all')).messageJsonPaths.length, 2);
    archive('overlapping', 'inbox/10000000000104');
    await assert.rejects(discoverMessengerArchive(root), /exactly one/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const page = (thread: string, number: number, names: string[], senders: string[]) =>
  parseConversationFile(
    `your_facebook_activity/messages/${thread}/message_${number}.json`,
    JSON.stringify({
      title: 'Group chat',
      thread_path: thread,
      participants: names.map((name) => ({ name })),
      messages: senders.map((name) => ({
        sender_name: name,
        timestamp_ms: 1700000000000,
        content: 'Example text',
      })),
      magic_words: [],
      is_still_participant: true,
    })
  );

void test('review combines pages and identifies known correspondents without treating the owner as a match', () => {
  const files = [
    page('inbox/10000000000101', 1, [owner, contact], [owner, contact]),
    page('inbox/10000000000102', 1, [owner, other], [other]),
    page('filtered_threads/10000000000103', 1, [owner, contact, other, 'Facebook User'], [other]),
    page('filtered_threads/10000000000103', 2, [owner, contact, other, 'Facebook User'], [owner]),
  ];
  const result = reviewMessengerThreads(files);
  assert.equal(result.ownerIdentified, true);
  assert.deepEqual(result.threads[result.threads.length - 1], {
    threadId: '10000000000103',
    title: 'Group chat',
    category: 'filtered_threads',
    messageCount: 2,
    participantCount: 4,
    includedByDefault: false,
    knownParticipants: [contact],
    ownerAndOtherSentText: true,
  });
  const ambiguous = reviewMessengerThreads(files.slice(0, 1));
  assert.equal(ambiguous.ownerIdentified, false);
  assert.equal(ambiguous.threads[0].ownerAndOtherSentText, null);
  assert.deepEqual(ambiguous.threads[0].knownParticipants, []);
});

void test('explicit IDs select across folders without importing neighbours or default chats', () => {
  const paths = [
    'inbox/10000000000101',
    'archived_threads/robin_10000000000102',
    'legacy_threads/10000000000103',
    'filtered_threads/10000000000104',
    'filtered_threads/100000000001040',
    'message_requests/10000000000105',
  ];
  const candidates = paths.map((threadPath) => ({ threadPath, participants: [{ name: owner }] }));
  const ids = new Set(['10000000000102', '10000000000103', '10000000000104']);
  assert.deepEqual(
    selectScopedThreadsForIngestion(candidates, undefined, undefined, undefined, ids).map(
      (t) => t.threadPath
    ),
    paths.slice(1, 4)
  );
});
