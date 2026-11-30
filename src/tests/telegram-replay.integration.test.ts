import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { resolveDemoCorpusPaths } from '../demo/corpus';
import { runIngestion } from '../ingestion/core/run-ingestion';
import { MESSENGER_DERIVATION } from '../ingestion/facebook-messenger/ingester';
import { buildMessengerMessageIdentityV2 } from '../ingestion/facebook-messenger/transform';
import { sha256Hex } from '../ingestion/shared/hash';
import { createTelegramIngestor } from '../ingestion/telegram/ingester';
import { legacyThreadId } from '../ingestion/telegram/legacy';
import { fields, MESSAGE, TRANSCRIPT } from '../ingestion/telegram/read';
import { RAW_LOCATOR, RAW_MESSAGE } from '../ingestion/telegram/replay';
import { renderGetToolText } from '../mcp/tools/tool-text';
import {
  createAssetService,
  AssetNotFoundError,
  AssetNotVisibleError,
} from '../query/asset-service';
import {
  EMPTY_REMOTE_EXPOSURE_POLICY,
  inheritTelegramCollectionVisibility,
  setCollectionRemoteVisibility,
} from '../query/exposure-policy';
import { createGetService } from '../query/get-service';
import { createIngestParameterReader, readIngestVectorization } from '../scripts/ingest-parameters';
import { createScratchDatabaseContext } from './support/scratch-database';

const message = {
  type: 'message',
  date_unixtime: '1700000000',
  from: 'Maya Lindqvist',
  from_id: 'user1002',
};
const omitted = '(File not included. Change data exporting settings to download.)';
const chat = (id: number, messages: readonly unknown[], name = 'Reading club') => ({
  id,
  type: 'private_group',
  name,
  messages,
});

async function withArchive(
  name: string,
  check: (archive: Awaited<ReturnType<typeof openArchive>>) => Promise<void>
) {
  const archive = await openArchive(name);
  try {
    await check(archive);
  } finally {
    await archive.close();
  }
}

async function openArchive(name: string) {
  const scratch = createScratchDatabaseContext('exomem_test_telegram_' + name + '_' + process.pid);
  await scratch.provisionOrThrow();
  const db = scratch.createClient();
  const root = await mkdtemp(join(tmpdir(), 'exomem-telegram-test-'));
  const exportTo = async (dir: string, json: unknown, files: Record<string, string> = {}) => {
    const path = join(root, dir);
    await mkdir(path);
    await Promise.all(
      Object.entries({ ...files, 'result.json': JSON.stringify(json) }).map(([file, contents]) =>
        writeFile(join(path, file), contents)
      )
    );
    return path;
  };
  const ingest = async (path: string, model = 'demo', dryRun = false) => {
    const params = createIngestParameterReader(
      'messenger_ingest',
      new Map([
        ['embedding-backend-type', 'deterministic'],
        ['embedding-model-name', model],
        ['embedding-dimensions', '32'],
      ])
    );
    return (
      await runIngestion(
        db,
        createTelegramIngestor(scratch.createClient),
        {
          ...MESSENGER_DERIVATION,
          sourceDirectoryPath: path,
          chatLocalTimezone: 'UTC',
          vectorization: readIngestVectorization(params),
          chunkRefreshMode: 'changed',
          batchSize: 50,
          profile: false,
        },
        { inputPath: path, dryRun }
      )
    ).metrics;
  };
  const record = (id: string) =>
    db.record.findFirstOrThrow({
      where: { recordTypeKey: MESSAGE, externalId: id },
      include: { currentVersion: { include: { assets: { include: { mediaAsset: true } } } } },
    });
  return {
    db,
    exportTo,
    ingest,
    record,
    close: async () => {
      await db.$disconnect();
      await scratch.drop();
      await rm(root, { recursive: true, force: true });
    },
  };
}

void test('older manifests heal search and matching media while edits, chat titles and current reactions survive', async () => {
  await withArchive('replay', async ({ db, exportTo, ingest, record }) => {
    const photo = {
      ...message,
      id: 1,
      text: 'Meet at six',
      photo: 'map.jpg',
      reactions: [{ type: 'emoji', emoji: '👍', count: 1 }],
    };
    const notice = {
      ...message,
      id: 2,
      text: 'Route update',
      from: 'Reading bulletin',
      from_id: 'channel2000',
    };
    const noHandle = {
      ...message,
      id: 3,
      text: 'Bring a book',
      from: 'Guest reader',
      from_id: undefined,
    };
    const old = await exportTo('old', chat(1002, [photo, notice, noHandle]));
    const newer = await exportTo(
      'new',
      chat(
        1002,
        [
          {
            ...photo,
            text: 'Meet at seven',
            edited_unixtime: '1700000100',
            photo: omitted,
            reactions: [{ type: 'custom_emoji', document_id: 'absent.webp', count: 25 }],
          },
          noHandle,
          noHandle,
        ],
        'New club name'
      )
    );
    const other = await exportTo(
      'other',
      chat(1003, [{ ...message, id: 1, text: 'Different club' }])
    );
    await ingest(old);
    await ingest(newer);
    await ingest(other);
    const before = await record('chat1003/1');
    assert.equal((await record('chat1002/1')).currentVersion?.assets.length, 0);
    await writeFile(join(old, 'map.jpg'), 'invented photo');
    await rename(join(newer, 'result.json'), join(newer, 'stored.json'));
    const repair = await ingest(old, 'model-two');
    assert.equal(repair.historicalSnapshot, true);
    assert.ok(Number(repair.embeddings) > 0);
    const repaired = await record('chat1002/1');
    assert.equal(repaired.currentVersion?.bodyText, 'Meet at seven');
    assert.equal(repaired.currentVersion.assets[0]?.mediaAsset.sha256, sha256Hex('invented photo'));
    const result = await createGetService({ prisma: db })({
      target: { ref: { id: repaired.id } },
      include: { reactions: true },
    });
    assert.deepEqual(
      result.related?.reactions?.items.map((r) => r.unattributedCount),
      [25]
    );
    assert.match(renderGetToolText(result), /25 unattributed/u);
    const transcript = await db.record.findFirstOrThrow({
      where: { recordTypeKey: TRANSCRIPT, collection: { externalId: 'chat1002' } },
      include: { currentVersion: true },
    });
    assert.equal(transcript.currentVersion?.title, 'New club name');
    assert.match(transcript.currentVersion.bodyText ?? '', /Reading bulletin Route update/u);
    assert.match(transcript.currentVersion.bodyText ?? '', /Guest reader Bring a book/u);
    assert.equal((await record('chat1003/1')).currentVersionId, before.currentVersionId);
    const locators = await db.rawItem.findMany({
      where: { rawTypeKey: RAW_LOCATOR, externalId: 'chat1002/3' },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(
      locators.map((l) => fields(l.metadata).json_pointers ?? [fields(l.metadata).json_pointer]),
      [['/messages/2'], ['/messages/1', '/messages/2']]
    );
    assert.equal(
      await db.rawItem.count({ where: { rawTypeKey: RAW_MESSAGE, externalId: 'chat1002/3' } }),
      1
    );
    assert.equal((await ingest(old, 'model-two')).embeddings, 0);
    assert.equal((await record('chat1002/1')).currentVersionId, repaired.currentVersionId);
    await rename(join(newer, 'stored.json'), join(newer, 'result.json'));
    await ingest(newer, 'model-two');
    assert.equal((await record('chat1002/1')).currentVersionId, repaired.currentVersionId);
    // v1 linked the manifest itself, with no per-snapshot locator rows.
    const newestHash = sha256Hex(await readFile(join(newer, 'result.json'), 'utf8'));
    await db.rawItem.deleteMany({
      where: {
        rawTypeKey: RAW_LOCATOR,
        sourcePath: { startsWith: 'export/' + newestHash + '/message/' },
      },
    });
    await ingest(old, 'model-two');
    assert.equal((await record('chat1002/1')).currentVersionId, repaired.currentVersionId);
  });
});

void test('legacy adoption previews its actual writes and keeps the collection restriction and current author', async () => {
  await withArchive('adoption', async ({ db, exportTo, ingest, record }) => {
    const source = await db.source.create({
      data: { key: 'telegram', name: 'Telegram', categoryKey: 'messaging' },
    });
    const collection = await db.collection.create({
      data: {
        sourceId: source.id,
        collectionTypeKey: 'messenger_thread',
        externalId: legacyThreadId('chat1002'),
      },
    });
    const person = await db.person.create({ data: { displayName: message.from } });
    const author = await db.personIdentity.create({
      data: { sourceId: source.id, personId: person.id, externalId: 'messenger_name:example' },
    });
    const text = 'Reading list';
    const oldKey = buildMessengerMessageIdentityV2({
      threadExternalId: legacyThreadId('chat1002'),
      timestampMs: 1700000000000,
      rawContentSha256: sha256Hex(text),
      occurrence: 0,
    }).sourceMessageKey;
    const legacy = await db.record.create({
      data: {
        sourceId: source.id,
        collectionId: collection.id,
        recordTypeKey: 'messenger_message',
        externalId: oldKey,
        modality: 'TEXT',
        authorPersonId: person.id,
        authorIdentityId: author.id,
      },
    });
    await db.recordParticipant.create({
      data: {
        recordId: legacy.id,
        personId: person.id,
        personIdentityId: author.id,
        roleKey: 'author',
      },
    });
    const attachment = {
      ...message,
      id: 1,
      text,
      file_name: 'reading.pdf',
      file: 'reading.pdf',
      file_size: 4,
      mime_type: 'application/pdf',
    };
    const first = await exportTo('first', chat(1002, [attachment]), { 'reading.pdf': 'book' });
    const preview = await ingest(first, 'demo', true);
    assert.equal(
      (await db.record.findUniqueOrThrow({ where: { id: legacy.id } })).recordTypeKey,
      'messenger_message'
    );
    const applied = await ingest(first);
    assert.deepEqual(preview.syncPlan, applied.syncPlan);
    const adopted = await record('chat1002/1');
    assert.equal(adopted.id, legacy.id);
    assert.equal(adopted.collectionId, collection.id);
    const authors = await db.recordParticipant.findMany({
      where: { recordId: adopted.id, roleKey: 'author' },
    });
    assert.deepEqual(
      authors.map((a) => a.personIdentityId),
      [adopted.authorIdentityId]
    );
    assert.notEqual(adopted.authorIdentityId, author.id);
    assert.ok(adopted.currentVersion);
    const asset = adopted.currentVersion.assets[0].mediaAsset;
    const second = await exportTo('second', chat(1002, [attachment], 'Reading group'), {
      'reading.pdf': 'book',
    });
    await ingest(second);
    const current = (await record('chat1002/1')).currentVersion;
    assert.ok(current);
    const replaced = current.assets[0].mediaAsset;
    assert.notEqual(asset.id, replaced.id);
    assert.equal(
      (await db.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } })).deletedAt instanceof
        Date,
      true
    );
    const readAsset = createAssetService({ prisma: db });
    await assert.rejects(
      readAsset({ assetId: asset.id, exclude: { collectionIds: [collection.id] } }),
      AssetNotFoundError
    );
    await assert.rejects(
      readAsset({ assetId: replaced.id, exclude: { collectionIds: [collection.id] } }),
      AssetNotVisibleError
    );
    const renamed = { ...attachment, file_name: 'books.pdf', file: 'books.pdf' };
    await ingest(await exportTo('renamed', chat(1002, [renamed]), { 'books.pdf': 'book' }));
    await ingest(await exportTo('omitted', chat(1002, [{ ...renamed, file: omitted }])));
    assert.equal(
      (await record('chat1002/1')).currentVersion?.assets[0]?.mediaAsset.sha256,
      sha256Hex('book')
    );
    const peer = {
      ...chat(1002, [{ ...message, id: 1, text: 'Direct message' }]),
      type: 'personal_chat',
    };
    await ingest(await exportTo('direct', peer));
    const hidden = await inheritTelegramCollectionVisibility(
      db,
      setCollectionRemoteVisibility(EMPTY_REMOTE_EXPOSURE_POLICY, collection.id, false)
    );
    const directId = (await record('user1002/1')).collectionId;
    assert.ok(directId);
    assert.equal(hidden.collections[directId].remote, false);
    await db.record.create({
      data: {
        sourceId: source.id,
        collectionId: collection.id,
        recordTypeKey: 'messenger_message',
        externalId: oldKey,
        modality: 'TEXT',
      },
    });
    const conflict = { adopted: 0, unmatched: 1 };
    assert.deepEqual((await ingest(first, 'demo', true)).legacy, conflict);
    assert.deepEqual((await ingest(first)).legacy, conflict);
  });
});

void test('demo seed attaches outgoing messages to the owner and imports nested rich media and formatted polls', async () => {
  await withArchive('rich', async ({ db, exportTo, ingest, record }) => {
    await ingest(resolveDemoCorpusPaths().telegramExportDirectory);
    const owner = await db.person.findFirstOrThrow({ where: { isPrimaryUser: true } });
    assert.equal((await record('chat4100200300/4')).authorPersonId, owner.id);
    const rich = {
      blocks: [
        {
          type: 'cover',
          block: { type: 'photo', photo: 'first.jpg', caption: { text: 'Cover caption' } },
        },
        {
          type: 'related_articles',
          articles: [{ title: 'Second reading', description: 'A chapter', photo: 'second.jpg' }],
        },
      ],
    };
    const poll = {
      question: [{ type: 'bold', text: 'Which chapter?' }],
      answers: [{ text: [{ type: 'italic', text: 'Chapter two' }] }],
    };
    await ingest(
      await exportTo(
        'rich',
        chat(1004, [
          { ...message, id: 1, rich_message: rich },
          { ...message, id: 2, poll },
        ]),
        { 'first.jpg': 'cover', 'second.jpg': 'article' }
      )
    );
    const row = await record('chat1004/1');
    assert.equal(row.currentVersion?.bodyText, 'Cover caption\nSecond reading\nA chapter');
    assert.equal(row.currentVersion.assets.length, 2);
    assert.equal(new Set(row.currentVersion.assets.map((a) => a.roleKey)).size, 2);
    assert.equal(
      (await record('chat1004/2')).currentVersion?.bodyText,
      'Which chapter?\nChapter two'
    );
  });
});
