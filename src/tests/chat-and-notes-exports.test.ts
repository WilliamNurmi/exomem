import { strict as assert } from 'node:assert';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEMO_LOCAL_TIMEZONE, DEMO_OWNER_NAME, DEMO_PEOPLE, resolveDemoCorpusPaths, stageDemoAppleMessagesDatabase } from '../demo/corpus';
import { loadChatExportConversationFiles, toMessengerConversation } from '../ingestion/chat-exports';
import { appleDateToUnixMs, readAppleMessagesDatabase } from '../ingestion/chat-exports/apple-messages';
import { loadTelegramConversations, parseTelegramExport } from '../ingestion/chat-exports/telegram';
import { loadWhatsAppConversations, parseWhatsAppChatText } from '../ingestion/chat-exports/whatsapp';
import { extractMessengerThreadExternalIdFromThreadPath } from '../ingestion/facebook-messenger/thread-identifiers';
import { buildThreadAggregations } from '../ingestion/facebook-messenger/transform';
import { rewriteNotionMarkdown, stageNotionExport, stripNotionIds } from '../ingestion/notes-exports/notion';

const PATHS = resolveDemoCorpusPaths();
const CAST = new Set<string>(DEMO_PEOPLE);
const DEMO_HANDLES = new Set<string>([DEMO_OWNER_NAME, 'maya.lindqvist@example.com', 'jonas.berg@example.com']);

const withTemporaryDirectory = async <T>(run: (directory: string) => Promise<T>): Promise<T> => {
  const directory = mkdtempSync(join(tmpdir(), 'exomem-exports-test-'));

  try {
    return await run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

void test('WhatsApp exports: iOS and Android lines, notices, media and multi-line messages', () => {
  const ios = parseWhatsAppChatText({
    title: 'Crew',
    sourcePath: 'crew/_chat.txt',
    localTimezone: 'Europe/Copenhagen',
    text: [
      '[08/06/2026, 19:02:11] Crew: Messages and calls are end-to-end encrypted.',
      '[08/06/2026, 19:02:40] Maya Lindqvist: New group',
      'second line',
      '[08/06/2026, 19:03:00] Jonas Berg: image omitted',
      '[14/06/2026, 9:05:00 PM] Robin Halden: Evening',
    ].join('\r\n'),
  });
  const android = parseWhatsAppChatText({
    title: 'Jonas Berg',
    sourcePath: 'jonas.txt',
    localTimezone: 'Europe/Copenhagen',
    text: ['6/27/26, 10:04 - Jonas Berg joined', '6/27/26, 10:04 - Robin Halden: Hi', '6/27/26, 10:20 - Jonas Berg: <Media omitted>'].join('\n'),
  });

  assert.deepEqual(
    ios.messages.map((message) => [message.senderName, message.text]),
    [
      ['Maya Lindqvist', 'New group\nsecond line'],
      ['Robin Halden', 'Evening'],
    ],
  );
  assert.equal(new Date(ios.messages[0].timestampMs).toISOString(), '2026-06-08T17:02:40.000Z');
  assert.equal(new Date(ios.messages[1].timestampMs).toISOString(), '2026-06-14T19:05:00.000Z');
  assert.deepEqual(android.messages.map((message) => message.text), ['Hi']);
  assert.equal(new Date(android.messages[0].timestampMs).toISOString(), '2026-06-27T08:04:00.000Z');
});

void test('demo WhatsApp export loads two chats spoken only by the cast', async () => {
  const conversations = await loadWhatsAppConversations({
    exportPath: PATHS.whatsAppExportDirectory,
    localTimezone: DEMO_LOCAL_TIMEZONE,
  });

  assert.deepEqual(conversations.map((conversation) => conversation.title).sort(), ['Jonas Berg', 'Porto planning']);
  conversations.forEach((conversation) => {
    conversation.participantNames.forEach((name) => { assert.ok(CAST.has(name), name); });
    assert.ok(conversation.messages.length >= 5);
  });
});

void test('Telegram exports: account and single-chat shapes, entity text, service messages', async () => {
  const single = parseTelegramExport(
    JSON.stringify({
      name: 'Priya Natarajan',
      id: 1001,
      messages: [
        { id: 1, type: 'service', date_unixtime: '1783585800', text: '' },
        { id: 2, type: 'message', date_unixtime: '1783585815', from: 'Priya Natarajan', text: ['Which ', { type: 'bold', text: 'edition' }, '?'] },
        { id: 3, type: 'message', date: '2026-07-09T08:41:50Z', from: null, text: 'Gone' },
      ],
    }),
    'result.json',
  );
  const demo = await loadTelegramConversations({ exportPath: PATHS.telegramExportDirectory, localTimezone: DEMO_LOCAL_TIMEZONE });

  assert.deepEqual(
    single[0].messages.map((message) => [message.senderName, message.text, message.timestampMs]),
    [
      ['Priya Natarajan', 'Which edition?', 1783585815000],
      ['Deleted Account', 'Gone', Date.parse('2026-07-09T08:41:50Z')],
    ],
  );
  assert.deepEqual(demo.map((conversation) => conversation.title), ['Book club', 'Priya Natarajan']);
  assert.ok(demo[0].messages.some((message) => message.text.includes('The best time to plant a tree')));
  demo.forEach((conversation) => {
    conversation.participantNames.forEach((name) => { assert.ok(CAST.has(name), name); });
  });
});

void test('Apple Messages: chat.db rows, attributedBody text, handles and Apple dates', async () => {
  await withTemporaryDirectory(async (directory) => {
    const databasePath = await stageDemoAppleMessagesDatabase(PATHS, directory);
    const conversations = readAppleMessagesDatabase(databasePath, DEMO_OWNER_NAME);
    const [maya, rota] = conversations;

    assert.deepEqual(conversations.map((conversation) => conversation.title), [
      'maya.lindqvist@example.com',
      'Balcony watering rota',
    ]);
    assert.ok(maya.messages.some((message) => message.senderName === DEMO_OWNER_NAME && message.text.startsWith('Finished Piranesi')));
    assert.equal(new Date(maya.messages[0].timestampMs).toISOString(), '2026-06-12T07:55:10.000Z');
    assert.equal(rota.participantNames.length, 3);
    conversations.forEach((conversation) => {
      conversation.participantNames.forEach((name) => { assert.ok(DEMO_HANDLES.has(name), name); });
    });
  });
  assert.equal(appleDateToUnixMs(0n), Date.UTC(2001, 0, 1));
  assert.equal(appleDateToUnixMs(86_400n), Date.UTC(2001, 0, 2));
});

void test('chat exports become Messenger threads with a stable numeric id and source order', async () => {
  const conversation = {
    chatKey: 'Porto planning',
    title: 'Porto planning',
    sourcePath: 'x',
    participantNames: ['Robin Halden', 'Maya Lindqvist'],
    messages: [
      { senderName: 'Maya Lindqvist', timestampMs: 1000, text: 'first' },
      { senderName: 'Robin Halden', timestampMs: 1000, text: 'second' },
      { senderName: 'Maya Lindqvist', timestampMs: 2000, text: 'third' },
    ],
  };
  const messenger = toMessengerConversation('whatsapp', conversation);
  const [thread] = buildThreadAggregations([{ archivePath: 'x', fileIndex: 0, conversation: messenger }]);
  const files = await loadChatExportConversationFiles('telegram', {
    exportPath: PATHS.telegramExportDirectory,
    localTimezone: DEMO_LOCAL_TIMEZONE,
  });

  assert.match(messenger.thread_path, /^inbox\/portoplanning_\d+$/u);
  assert.equal(messenger.thread_path, toMessengerConversation('whatsapp', { ...conversation, messages: [] }).thread_path);
  assert.notEqual(messenger.thread_path, toMessengerConversation('telegram', conversation).thread_path);
  assert.ok(extractMessengerThreadExternalIdFromThreadPath(messenger.thread_path).length > 0);
  assert.deepEqual(thread.messages.map((message) => message.rawContent), ['first', 'second', 'third']);
  assert.equal(files.length, 2);
});

void test('Notion exports are staged as plain notes whose links still resolve', async () => {
  assert.equal(stripNotionIds('Home 0a1b2c3d4e5f60718293a4b5c6d7e8f9/Reading list 1b2c3d4e5f60718293a4b5c6d7e8f90a.md'), 'Home/Reading list.md');
  assert.equal(
    rewriteNotionMarkdown('[Gift ideas](Gift%20ideas%202c3d4e5f60718293a4b5c6d7e8f90a1b.md) and [site](https://example.com/a%200a1b2c3d4e5f60718293a4b5c6d7e8f9.md)'),
    '[Gift ideas](Gift%20ideas.md) and [site](https://example.com/a%200a1b2c3d4e5f60718293a4b5c6d7e8f9.md)',
  );

  await withTemporaryDirectory(async (directory) => {
    const stagingPath = join(directory, 'vault');
    const result = await stageNotionExport({ exportPath: PATHS.notionExportDirectory, stagingPath });

    assert.equal(result.markdownFileCount, 4);
    assert.deepEqual(readdirSync(join(stagingPath, 'Home')).sort(), ['Flat maintenance.md', 'Gift ideas.md', 'Reading list.md']);
    assert.ok(readFileSync(join(stagingPath, 'Home.md'), 'utf8').includes('(Home/Reading%20list.md)'));
    await stageNotionExport({ exportPath: PATHS.notionExportDirectory, stagingPath });
    await assert.rejects(
      stageNotionExport({ exportPath: PATHS.notionExportDirectory, stagingPath: PATHS.appleNotesExportDirectory }),
      /Refusing to replace/u,
    );
  });
});
