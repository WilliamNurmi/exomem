import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

import { z } from 'zod';

// The demo workspace is a synthetic person's memories. Nothing in src/demo/corpus
// may describe a real person; the cast below is the whole population.
export const DEMO_OWNER_NAME = 'Robin Halden';
export const DEMO_PEOPLE = [DEMO_OWNER_NAME, 'Maya Lindqvist', 'Jonas Berg', 'Priya Natarajan'] as const;
export const DEMO_LOCAL_TIMEZONE = 'Europe/Copenhagen';
export const DEMO_AUDIO_ROOT_DIR = '/demo/recordings';
export const DEMO_OBSIDIAN_VAULT_KEY = 'demo_vault';
export const DEMO_IMPORT_LABEL = 'demo_seed';
export { assertDemoDatabaseUrl, DEMO_DATABASE_NAME_SUFFIX } from './database-name';

const MESSENGER_EXPORT_TOP_LEVEL_DIRECTORY = 'your_facebook_activity';
const STAGED_MESSENGER_ARCHIVE_NAME = 'demo-messenger.zip';

export interface DemoCorpusPaths {
  readonly root: string;
  readonly messengerExportDirectory: string;
  readonly obsidianVaultDirectory: string;
  readonly recordingsHandoffDirectory: string;
  readonly whatsAppExportDirectory: string;
  readonly lastfmExportDirectory: string;
  readonly appleMusicExportDirectory: string;
  readonly spotifyExportDirectory: string;
  readonly telegramExportDirectory: string;
  readonly appleMessagesSpecPath: string;
  readonly notionExportDirectory: string;
  readonly appleNotesExportDirectory: string;
}

export interface StagedDemoMessengerArchive {
  readonly sourceDirectory: string;
  readonly archivePath: string;
}

export const resolveDemoCorpusPaths = (repositoryRoot: string = process.cwd()): DemoCorpusPaths => {
  const root = resolve(repositoryRoot, 'src/demo/corpus');

  return {
    root,
    messengerExportDirectory: join(root, 'facebook'),
    obsidianVaultDirectory: join(root, 'obsidian'),
    recordingsHandoffDirectory: join(root, 'recordings'),
    whatsAppExportDirectory: join(root, 'whatsapp'),
    lastfmExportDirectory: join(root, 'lastfm'),
    appleMusicExportDirectory: join(root, 'apple-music'),
    spotifyExportDirectory: join(root, 'spotify'),
    telegramExportDirectory: join(root, 'telegram'),
    appleMessagesSpecPath: join(root, 'apple-messages/messages.json'),
    notionExportDirectory: join(root, 'notion/export'),
    appleNotesExportDirectory: join(root, 'apple-notes/export'),
  };
};

const executeFile = promisify(execFile);

// Messenger ingestion reads zipped Facebook exports, so the unpacked corpus is
// zipped into a scratch directory exactly as a user's download would arrive.
export const stageDemoMessengerArchive = async (
  paths: DemoCorpusPaths,
  stagingDirectory: string,
): Promise<StagedDemoMessengerArchive> => {
  const sourceDirectory = join(stagingDirectory, 'facebook');
  const archivePath = join(sourceDirectory, STAGED_MESSENGER_ARCHIVE_NAME);

  await mkdir(sourceDirectory, { recursive: true });
  await executeFile('zip', ['-qrX', archivePath, MESSENGER_EXPORT_TOP_LEVEL_DIRECTORY], {
    cwd: paths.messengerExportDirectory,
  });

  return { sourceDirectory, archivePath };
};


const APPLE_EPOCH_OFFSET_MS = Date.UTC(2001, 0, 1);
const NANOSECONDS_PER_MILLISECOND = 1_000_000n;
// The start of an NSAttributedString typedstream up to the string length byte.
const ATTRIBUTED_BODY_PREAMBLE = Buffer.concat([
  Buffer.from([0x04, 0x0b]),
  Buffer.from('streamtyped'),
  Buffer.from([0x81, 0xe8, 0x03, 0x84, 0x01, 0x40, 0x84, 0x84, 0x84, 0x12]),
  Buffer.from('NSAttributedString'),
  Buffer.from([0x00, 0x84, 0x84, 0x08]),
  Buffer.from('NSObject'),
  Buffer.from([0x00, 0x85, 0x92, 0x84, 0x84, 0x84, 0x08]),
  Buffer.from('NSString'),
  Buffer.from([0x01, 0x94, 0x84, 0x01, 0x2b]),
]);
const SINGLE_BYTE_LENGTH_LIMIT = 0x80;
const UINT16_LENGTH_MARKER = 0x81;

const demoAppleMessagesSpecSchema = z.object({
  chats: z.array(
    z.object({
      guid: z.string().min(1),
      chatIdentifier: z.string().min(1),
      displayName: z.string().nullable(),
      messages: z.array(
        z.object({
          at: z.iso.datetime(),
          fromMe: z.boolean(),
          handle: z.string().nullable(),
          text: z.string().min(1),
          // Modern macOS keeps most message text only in attributedBody.
          attributedBodyOnly: z.boolean().optional(),
        }),
      ),
    }),
  ),
});

const encodeAttributedBody = (text: string): Buffer => {
  const utf8 = Buffer.from(text, 'utf8');
  const length =
    utf8.length < SINGLE_BYTE_LENGTH_LIMIT
      ? Buffer.from([utf8.length])
      : Buffer.from([UINT16_LENGTH_MARKER, utf8.length & 0xff, utf8.length >> 8]);

  return Buffer.concat([ATTRIBUTED_BODY_PREAMBLE, length, utf8, Buffer.from([0x86, 0x84])]);
};

// Apple Messages has no export format: the importer reads a copy of chat.db, so
// the readable spec is written into a database with the columns it queries.
export const stageDemoAppleMessagesDatabase = async (
  paths: DemoCorpusPaths,
  stagingDirectory: string,
): Promise<string> => {
  const spec = demoAppleMessagesSpecSchema.parse(JSON.parse(await readFile(paths.appleMessagesSpecPath, 'utf8')));
  const databaseDirectory = join(stagingDirectory, 'apple-messages');
  const databasePath = join(databaseDirectory, 'chat.db');

  await mkdir(databaseDirectory, { recursive: true });

  const database = new DatabaseSync(databasePath);

  try {
    database.exec(`
      CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, guid TEXT, display_name TEXT, chat_identifier TEXT);
      CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT UNIQUE);
      CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT UNIQUE, text TEXT, attributedBody BLOB, date INTEGER, is_from_me INTEGER, handle_id INTEGER);
      CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    `);

    const insertChat = database.prepare('INSERT INTO chat (guid, display_name, chat_identifier) VALUES (?, ?, ?)');
    const insertHandle = database.prepare('INSERT OR IGNORE INTO handle (id) VALUES (?)');
    const selectHandle = database.prepare('SELECT ROWID AS handle_id FROM handle WHERE id = ?');
    const insertMessage = database.prepare(
      'INSERT INTO message (guid, text, attributedBody, date, is_from_me, handle_id) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const insertJoin = database.prepare('INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)');

    spec.chats.forEach((chat) => {
      const chatId = insertChat.run(chat.guid, chat.displayName, chat.chatIdentifier).lastInsertRowid;

      chat.messages.forEach((message, index) => {
        if (message.handle !== null) {
          insertHandle.run(message.handle);
        }

        const handleId =
          message.handle === null ? 0 : Number(selectHandle.get(message.handle)?.handle_id ?? 0);
        const appleDate = BigInt(Date.parse(message.at) - APPLE_EPOCH_OFFSET_MS) * NANOSECONDS_PER_MILLISECOND;
        const messageId = insertMessage.run(
          `demo-${chat.guid}-${index}`,
          message.attributedBodyOnly === true ? null : message.text,
          message.attributedBodyOnly === true ? encodeAttributedBody(message.text) : null,
          appleDate,
          message.fromMe ? 1 : 0,
          handleId,
        ).lastInsertRowid;

        insertJoin.run(chatId, messageId);
      });
    });
  } finally {
    database.close();
  }

  return databasePath;
};
