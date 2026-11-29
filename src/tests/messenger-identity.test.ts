import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  buildThreadAggregations,
  MESSENGER_MESSAGE_IDENTITY_V2_PREFIX,
} from '../ingestion/facebook-messenger/transform';
import { isMessengerTombstoneDisplayName } from '../ingestion/facebook-messenger/transcript-history';
import {
  MessengerMessage,
  ParsedConversationFile,
} from '../ingestion/facebook-messenger/types';

const message = (input: {
  readonly sender: string;
  readonly timestampMs: number;
  readonly content: string;
}): MessengerMessage => ({
  sender_name: input.sender,
  timestamp_ms: input.timestampMs,
  content: input.content,
});

const conversationFile = (input: {
  readonly fileIndex: number;
  readonly threadPath: string;
  readonly title: string;
  readonly messages: readonly MessengerMessage[];
}): ParsedConversationFile => ({
  archivePath: `your_facebook_activity/messages/${input.threadPath}/message_${String(input.fileIndex)}.json`,
  fileIndex: input.fileIndex,
  conversation: {
    title: input.title,
    thread_path: input.threadPath,
    participants: [{ name: 'Winnie' }, { name: input.title }],
    messages: input.messages,
    magic_words: [],
    is_still_participant: true,
  },
});

const M1 = message({ sender: 'Alice', timestampMs: 1_600_000_100_000, content: 'first' });
const M2 = message({ sender: 'Winnie', timestampMs: 1_600_000_200_000, content: 'second' });
const M3 = message({ sender: 'Alice', timestampMs: 1_600_000_300_000, content: 'third' });
const M4 = message({ sender: 'Winnie', timestampMs: 1_600_000_400_000, content: 'fourth' });

void test('v2 message identity survives pagination shifts, thread renames, and sender tombstones', () => {
  // Dump A: one file, newest-first.
  const dumpA = buildThreadAggregations(
    [
      conversationFile({
        fileIndex: 1,
        threadPath: 'inbox/alice_1111',
        title: 'Alice',
        messages: [M3, M2, M1],
      }),
    ],
    { messageIdentityVersion: 'v2' }
  );
  // Dump B: a new message re-paginates the export, the thread slug changed
  // after the account deletion, and Alice's messages carry the tombstone name.
  const tombstone = (original: MessengerMessage): MessengerMessage => ({
    ...original,
    sender_name: 'Facebook User',
  });
  const dumpB = buildThreadAggregations(
    [
      conversationFile({
        fileIndex: 1,
        threadPath: 'inbox/facebook_user_1111',
        title: 'Facebook User',
        messages: [M4, tombstone(M3)],
      }),
      conversationFile({
        fileIndex: 2,
        threadPath: 'inbox/facebook_user_1111',
        title: 'Facebook User',
        messages: [M2, tombstone(M1)],
      }),
    ],
    { messageIdentityVersion: 'v2' }
  );

  const keysA = new Map(
    dumpA[0].messages.map((entry) => [entry.rawContent, entry.sourceMessageKey])
  );
  const keysB = new Map(
    dumpB[0].messages.map((entry) => [entry.rawContent, entry.sourceMessageKey])
  );

  ['first', 'second', 'third'].forEach((content) => {
    assert.equal(keysB.get(content), keysA.get(content));
  });
  assert.equal(
    dumpA[0].messages.every((entry) =>
      entry.sourceMessageKey.startsWith(`${MESSENGER_MESSAGE_IDENTITY_V2_PREFIX}1111:`)
    ),
    true
  );
  assert.notEqual(keysB.get('fourth'), undefined);

  // Order keys are dump-stable too.
  const orderA = new Map(
    dumpA[0].messages.map((entry) => [entry.rawContent, entry.sourceOrderKey])
  );
  const orderB = new Map(
    dumpB[0].messages.map((entry) => [entry.rawContent, entry.sourceOrderKey])
  );

  ['first', 'second', 'third'].forEach((content) => {
    assert.equal(orderB.get(content), orderA.get(content));
  });
});

void test('v2 identity disambiguates identical messages at the same timestamp by occurrence', () => {
  const duplicate = message({
    sender: 'Winnie',
    timestampMs: 1_600_000_500_000,
    content: 'ok',
  });
  const threads = buildThreadAggregations(
    [
      conversationFile({
        fileIndex: 1,
        threadPath: 'inbox/alice_1111',
        title: 'Alice',
        messages: [duplicate, duplicate],
      }),
    ],
    { messageIdentityVersion: 'v2' }
  );
  const keys = threads[0].messages.map((entry) => entry.sourceMessageKey);

  assert.equal(new Set(keys).size, 2);
  assert.equal(keys.every((key) => key.includes(':1600000500000:')), true);
  assert.deepEqual(
    keys.map((key) => key.slice(key.lastIndexOf(':') + 1)).sort(),
    ['0', '1']
  );
});

void test('v1 message identity remains pagination-dependent (legacy reproduction mode)', () => {
  const dumpA = buildThreadAggregations(
    [
      conversationFile({
        fileIndex: 1,
        threadPath: 'inbox/alice_1111',
        title: 'Alice',
        messages: [M3, M2, M1],
      }),
    ],
    { messageIdentityVersion: 'v1' }
  );
  const dumpB = buildThreadAggregations(
    [
      conversationFile({
        fileIndex: 1,
        threadPath: 'inbox/alice_1111',
        title: 'Alice',
        messages: [M4, M3],
      }),
      conversationFile({
        fileIndex: 2,
        threadPath: 'inbox/alice_1111',
        title: 'Alice',
        messages: [M2, M1],
      }),
    ],
    { messageIdentityVersion: 'v1' }
  );
  const keysA = new Map(
    dumpA[0].messages.map((entry) => [entry.rawContent, entry.sourceMessageKey])
  );
  const keysB = new Map(
    dumpB[0].messages.map((entry) => [entry.rawContent, entry.sourceMessageKey])
  );

  assert.notEqual(keysB.get('first'), keysA.get('first'));
});

void test('messenger tombstone display names are detected', () => {
  assert.equal(isMessengerTombstoneDisplayName('Facebook User'), true);
  assert.equal(isMessengerTombstoneDisplayName('facebook user'), true);
  assert.equal(isMessengerTombstoneDisplayName('[unknown_sender]'), true);
  assert.equal(isMessengerTombstoneDisplayName(''), true);
  assert.equal(isMessengerTombstoneDisplayName('Alice'), false);
});
