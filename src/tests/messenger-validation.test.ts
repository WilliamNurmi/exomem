import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  parseConversationFile,
  parseMessageFileIndex,
} from '../ingestion/facebook-messenger/validation';

void test('parseMessageFileIndex reads index from valid messenger path', () => {
  const inboxIndex = parseMessageFileIndex(
    'your_facebook_activity/messages/inbox/thread_1/message_14.json',
  );
  const e2eeIndex = parseMessageFileIndex(
    'your_facebook_activity/messages/e2ee_cutover/thread_1/message_3.json',
  );

  assert.equal(inboxIndex, 14);
  assert.equal(e2eeIndex, 3);
});

void test('parseMessageFileIndex accepts optional conversation folders', () => {
  ['archived_threads', 'filtered_threads', 'message_requests', 'legacy_threads'].forEach((folder) => {
    const path = `your_facebook_activity/messages/${folder}/thread_1/message_14.json`;
    assert.equal(parseMessageFileIndex(path), 14);
  });
});

void test('parseMessageFileIndex rejects non-conversation paths', () => {
  assert.throws(() =>
    parseMessageFileIndex(
      'your_facebook_activity/messages/photos/thread_1/message_14.json',
    ),
  );
});

void test('parseConversationFile validates minimum schema', () => {
  const parsed = parseConversationFile(
    'your_facebook_activity/messages/inbox/thread_1/message_1.json',
    JSON.stringify({
      title: 'Thread',
      thread_path: 'inbox/thread_1',
      participants: [{ name: 'Alice' }, { name: 'Bob' }],
      messages: [
        {
          sender_name: 'Alice',
          timestamp_ms: 1700000000000,
          content: 'Hello',
        },
      ],
      magic_words: [],
      is_still_participant: true,
    }),
  );

  assert.equal(parsed.fileIndex, 1);
  assert.equal(parsed.conversation.messages.length, 1);
});

void test('parseConversationFile throws for missing required fields', () => {
  assert.throws(() =>
    parseConversationFile(
      'your_facebook_activity/messages/inbox/thread_1/message_1.json',
      JSON.stringify({
        title: 'Thread',
        thread_path: 'inbox/thread_1',
        messages: [],
        magic_words: [],
        is_still_participant: true,
      }),
    ),
  );
});

void test('missing Meta account labels preserve the message and its unattributed reaction', () => {
  const parsed = parseConversationFile(
    'your_facebook_activity/messages/inbox/thread_1/message_1.json',
    JSON.stringify({
      title: 'Group',
      thread_path: 'inbox/thread_1',
      participants: [{ name: null }],
      messages: [{ timestamp_ms: 1700000000000, reactions: [{ reaction: '👍' }] }],
      magic_words: [],
      is_still_participant: true,
    }),
  );
  assert.equal(parsed.conversation.messages[0].sender_name, '');
  assert.equal(parsed.conversation.messages[0].reactions?.[0].actor, '');
});
