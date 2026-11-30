import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runIngestion } from '../ingestion/core/run-ingestion';
import { MESSENGER_DERIVATION } from '../ingestion/facebook-messenger/ingester';
import { buildMessengerMessageIdentityV2 } from '../ingestion/facebook-messenger/transform';
import { sha256Hex } from '../ingestion/shared/hash';
import { createTelegramIngestor } from '../ingestion/telegram/ingester';
import { fields, MESSAGE, readTelegramSnapshot, TRANSCRIPT } from '../ingestion/telegram/read';
import { createAssetService } from '../query/asset-service';
import { getChatReactions } from '../query/chat-reactions';
import { createGetService } from '../query/get-service';
import { createIngestParameterReader, readIngestVectorization } from '../scripts/ingest-parameters';
import { createScratchDatabaseContext } from './support/scratch-database';

void test('Telegram repeats, versions edits, retains partial history, resolves native replies and distinguishes reaction totals from recent actors', async (t) => {
  const scratch = createScratchDatabaseContext('exomem_test_telegram_native');
  const provision = await scratch.provision();
  if (provision.kind === 'skip') {
    t.skip(provision.reason);
    return;
  }
  const prisma = scratch.createClient();
  const root = await mkdtemp(join(tmpdir(), 'exomem-telegram-'));
  try {
    const first = join(root, 'first'),
      next = join(root, 'next');
    await mkdir(join(first, 'photos'), { recursive: true });
    await mkdir(next);
    await writeFile(join(first, 'photos', 'map.jpg'), 'synthetic image');
    await writeFile(join(first, 'first-sticker.webp'), 'synthetic sticker bytes');
    await writeFile(join(next, 'renamed-sticker.webp'), 'synthetic sticker bytes');
    const customReaction = (document: string) => ({
      type: 'custom_emoji',
      document_id: document,
      count: 2,
    });
    const stickerChoice = 'custom_emoji:sha256:' + sha256Hex('synthetic sticker bytes');
    const base = {
      type: 'message',
      from: 'Robin Halden',
      from_id: 'user1001',
      date_unixtime: '1700000000',
    };
    const response = {
      ...base,
      id: 2,
      text: 'Meet at the station',
      reply_to_message_id: 9,
      reply_to_peer_id: 'user2002',
    };
    const picture = {
      ...base,
      id: 1,
      text: '',
      photo: 'photos/map.jpg',
      reactions: [
        {
          type: 'emoji',
          emoji: '👍',
          count: 1,
          recent: [{ from: 'Maya Lindqvist', from_id: 'user2002', date: '2023-11-14T18:00:00' }],
        },
        customReaction('first-sticker.webp'),
      ],
    };
    const chat = { id: 2002, type: 'private_group', name: 'Map club' };
    const contact = { id: 2002, type: 'personal_chat', name: 'Maya Lindqvist' };
    const owner = {
      personal_information: { user_id: 1001, first_name: 'Robin', last_name: 'Halden' },
    };
    const doc = {
      chats: {
        list: [
          { ...chat, messages: [picture, response, picture] },
          { ...contact, messages: [{ ...base, id: 1, text: 'Old meeting notes' }] },
        ],
      },
    };
    await writeFile(join(first, 'result.json'), JSON.stringify(doc));
    // An attached JSON document can have the same name as the Desktop manifest.
    await writeFile(join(first, 'photos', 'result.json'), '{}');
    assert.equal((await readTelegramSnapshot(root, 'UTC')).history.events.length, 3);
    const cfg = createIngestParameterReader(
      'messenger_ingest',
      new Map([
        ['embedding-backend-type', 'deterministic'],
        ['embedding-model-name', 'demo'],
        ['embedding-dimensions', '32'],
      ])
    );
    const ingest = (directory: string) =>
      runIngestion(
        prisma,
        createTelegramIngestor(scratch.createClient),
        {
          ...MESSENGER_DERIVATION,
          sourceDirectoryPath: directory,
          chatLocalTimezone: 'UTC',
          vectorization: readIngestVectorization(cfg),
          chunkRefreshMode: 'changed',
          batchSize: 50,
          profile: false,
        },
        { inputPath: directory, dryRun: false }
      );
    const source = await prisma.source.create({
      data: { key: 'telegram', name: 'Telegram', categoryKey: 'messaging' },
    });
    const oldKey = buildMessengerMessageIdentityV2({
      threadExternalId: BigInt('0x' + sha256Hex('telegram:2002').slice(0, 13)).toString(),
      timestampMs: Number(base.date_unixtime) * 1000,
      rawContentSha256: sha256Hex(response.text),
      occurrence: 0,
    }).sourceMessageKey;
    const legacy = await prisma.record.create({
      data: {
        sourceId: source.id,
        recordTypeKey: 'messenger_message',
        externalId: oldKey,
        modality: 'TEXT',
      },
    });
    assert.deepEqual((await ingest(first)).metrics.legacy, { adopted: 1, unmatched: 0 });
    assert.equal(await prisma.rawItem.count({ where: { rawTypeKey: 'telegram_message_json' } }), 3);
    const repeated = await prisma.rawItem.findFirstOrThrow({
      where: { sourceId: source.id, externalId: 'chat2002/1', rawTypeKey: 'telegram_message_location' },
    });
    assert.deepEqual(fields(repeated.metadata).json_pointers, [
      '/chats/list/0/messages/0',
      '/chats/list/0/messages/2',
    ]);
    assert.equal(await prisma.record.count({ where: { recordTypeKey: MESSAGE } }), 3);
    const before = await prisma.recordVersion.count();
    assert.equal((await ingest(first)).metrics.embeddings, 0);
    assert.equal(await prisma.recordVersion.count(), before);
    const asset = await prisma.mediaAsset.findFirstOrThrow();
    assert.equal(
      (await createAssetService({ prisma })({ assetId: asset.id })).bytes.toString(),
      'synthetic image'
    );
    const target = await prisma.record.findFirstOrThrow({ where: { externalId: 'chat2002/1' } });
    assert.equal(target.modality, 'IMAGE');
    assert.ok(
      (await getChatReactions(prisma, target.id))?.items.some((r) => r.emoji === stickerChoice)
    );
    assert.equal((await getChatReactions(prisma, target.id))?.items[0].actorKey, 'user2002');
    await writeFile(
      join(next, 'result.json'),
      JSON.stringify({
        ...owner,
        chats: {
          list: [
            {
              ...chat,
              name: 'Map readers',
              messages: [
                {
                  ...picture,
                  photo: '(File not included. Change data exporting settings to download.)',
                  reactions: [
                    { type: 'emoji', emoji: '👍', count: 3 },
                    customReaction('renamed-sticker.webp'),
                  ],
                },
                { ...response, text: 'Meet at the library', edited_unixtime: '1700000100' },
              ],
            },
            { ...contact, name: null, messages: [{ ...base, id: 9, text: 'Bring the map' }] },
          ],
        },
      })
    );
    await assert.rejects(() => readTelegramSnapshot(root, 'UTC'), /Multiple Telegram exports/);
    await ingest(next);
    assert.equal(
      (
        await prisma.collection.findFirstOrThrow({
          where: { sourceId: source.id, externalId: 'user2002' },
        })
      ).title,
      contact.name
    );
    const primary = await prisma.personIdentity.findFirstOrThrow({
      where: { sourceId: source.id, externalId: 'user1001' },
      include: { person: true },
    });
    assert.equal(primary.person.isPrimaryUser, true);
    assert.equal(
      await prisma.recordRelation.count({
        where: { relationTypeKey: 'reply_to', toRecord: { externalId: 'user2002/9' } },
      }),
      1
    );
    const reply = await prisma.record.findFirstOrThrow({
      where: { externalId: 'chat2002/2' },
      include: { versions: true, currentVersion: true },
    });
    assert.equal(reply.versions.length, 2);
    assert.equal(reply.id, legacy.id);
    assert.equal(reply.currentVersion?.bodyText, 'Meet at the library');
    assert.equal(
      await prisma.record.count({
        where: {
          recordTypeKey: TRANSCRIPT,
          currentVersion: { bodyText: { contains: 'Old meeting notes' } },
        },
      }),
      1
    );
    const retained = await prisma.record.findUniqueOrThrow({
      where: { id: target.id },
      include: { currentVersion: { include: { assets: true } } },
    });
    assert.equal(retained.currentVersion?.assets[0].mediaAssetId, asset.id);
    const reactions = await getChatReactions(prisma, target.id);
    assert.equal(
      reactions?.items.filter((r) => r.emoji === stickerChoice && r.status === 'observed').length,
      1
    );
    assert.ok(reactions.items.some((r) => r.actorKey === 'user2002' && r.status === 'retained'));
    assert.ok(reactions.items.some((r) => r.actorKey === null && r.unattributedCount === 3));
    const opened = await createGetService({ prisma })({
      target: { ref: { id: target.id } },
      include: { reactions: true, assets: true, rawProvenance: true },
    });
    assert.equal(opened.related?.assets?.[0]?.id, asset.id);
    assert.deepEqual(opened.related.reactions?.items, reactions.items);
    assert.equal((await ingest(first)).metrics.historicalSnapshot, true);
    assert.equal((await ingest(next)).metrics.embeddings, 0);
  } finally {
    await prisma.$disconnect();
    await scratch.drop();
    await rm(root, { force: true, recursive: true });
  }
});
