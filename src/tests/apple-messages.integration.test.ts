import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { resolveDemoCorpusPaths, stageDemoAppleMessagesDatabase } from '../demo/corpus';
import { decodeAttributedBody } from '../ingestion/apple-messages/body';
import { appleMessagesIngestor } from '../ingestion/apple-messages/ingester';
import { MESSAGE, readAppleHistory } from '../ingestion/apple-messages/read';
import { readSnapshot } from '../ingestion/apple-messages/snapshot';
import { runIngestion } from '../ingestion/core/run-ingestion';
import { MESSENGER_DERIVATION } from '../ingestion/facebook-messenger/ingester';
import { createAssetService } from '../query/asset-service';
import { createGetService } from '../query/get-service';
import { createIngestParameterReader, readIngestVectorization } from '../scripts/ingest-parameters';
import { createScratchDatabaseContext } from './support/scratch-database';

const stage = (root: string) =>
  execFileSync('python3', [
    'src/scripts/export-apple-messages.py',
    '--library',
    join(root, 'apple-messages'),
    '--output',
    join(root, 'archive'),
  ]);
void test('native Messages snapshots preserve GUIDs, source rows, tapbacks, replies and available media through reimports', async (t) => {
  const scratch = createScratchDatabaseContext('exomem_test_apple_messages_native');
  const provision = await scratch.provision();
  if (provision.kind === 'skip') {
    t.skip(provision.reason);
    return;
  }
  const root = mkdtempSync(join(tmpdir(), 'exomem-apple-messages-'));
  const prisma = scratch.createClient();
  try {
    const path = await stageDemoAppleMessagesDatabase(resolveDemoCorpusPaths(), root);
    const db = new DatabaseSync(path);
    db.exec(`ALTER TABLE message ADD COLUMN reply_to_guid TEXT;
      ALTER TABLE message ADD COLUMN thread_originator_guid TEXT;
      ALTER TABLE message ADD COLUMN associated_message_guid TEXT;
      ALTER TABLE message ADD COLUMN associated_message_type INTEGER;
      ALTER TABLE message ADD COLUMN date_edited INTEGER;
      CREATE TABLE attachment(guid TEXT,filename TEXT,mime_type TEXT,transfer_name TEXT,total_bytes INTEGER);
      CREATE TABLE message_attachment_join(message_id INTEGER,attachment_id INTEGER);
      INSERT INTO attachment VALUES ('file-one','/Users/tester/Library/Messages/Attachments/map.pdf','application/pdf','maps/Station map.pdf',500),
        ('file-two',NULL,'image/png','missing.png',100);
      INSERT INTO message_attachment_join VALUES(2,1),(2,2);
      UPDATE message SET text='' WHERE attributedBody IS NOT NULL;
      UPDATE message SET text=NULL,attributedBody=NULL,reply_to_guid=(SELECT guid FROM message WHERE rowid=1) WHERE rowid=2;
      UPDATE message SET associated_message_guid='p:0/'||(SELECT guid FROM message WHERE rowid=2),associated_message_type=3001 WHERE rowid=3`);
    db.close();
    const attachments = join(root, 'apple-messages', 'Attachments');
    mkdirSync(attachments);
    const file = join(attachments, 'map.pdf');
    writeFileSync(file, 'synthetic PDF bytes');
    stage(root);
    const sourceDirectoryPath = join(root, 'archive');
    const snapshot = await readSnapshot(sourceDirectoryPath);
    assert.deepEqual((await readSnapshot(snapshot.path)).inventory, snapshot.inventory);
    const history = readAppleHistory(snapshot);
    assert.ok(history.events.some((e) => e.body?.startsWith('Finished Piranesi')));
    assert.ok(
      history.events.some((e) => e.tapback?.action === 'remove' && e.tapback.name === 'like')
    );
    const read = createIngestParameterReader(
      'messenger_ingest',
      new Map([
        ['embedding-backend-type', 'deterministic'],
        ['embedding-model-name', 'demo'],
        ['embedding-dimensions', '32'],
      ])
    );
    const config = {
      ...MESSENGER_DERIVATION,
      sourceDirectoryPath,
      vectorization: readIngestVectorization(read),
      chunkRefreshMode: 'changed' as const,
      batchSize: 50,
      profile: false,
    };
    const ingest = () =>
      runIngestion(prisma, appleMessagesIngestor, config, {
        inputPath: sourceDirectoryPath,
        dryRun: false,
      });
    await ingest();
    assert.equal(await prisma.record.count({ where: { recordTypeKey: MESSAGE } }), 10);
    assert.equal(await prisma.rawItem.count({ where: { rawTypeKey: 'apple_messages_row' } }), 10);
    assert.deepEqual(
      (await prisma.recordRelation.findMany({ select: { relationTypeKey: true } }))
        .map((r) => r.relationTypeKey)
        .sort(),
      ['reaction_to', 'reply_to']
    );
    const asset = await prisma.mediaAsset.findFirstOrThrow();
    assert.equal(
      (await createAssetService({ prisma })({ assetId: asset.id })).bytes.toString(),
      'synthetic PDF bytes'
    );
    const before = await prisma.recordVersion.count();
    assert.equal((await ingest()).metrics.embeddings, 0);
    assert.equal(await prisma.recordVersion.count(), before);
    const changed = new DatabaseSync(path);
    changed.exec(
      "UPDATE message SET text='Edited train schedule',date_edited=100000 WHERE ROWID=2; DELETE FROM message WHERE ROWID=1"
    );
    changed.close();
    rmSync(file);
    stage(root);
    await ingest();
    assert.equal(await prisma.record.count({ where: { recordTypeKey: MESSAGE } }), 10);
    assert.equal(await prisma.recordRelation.count({ where: { relationTypeKey: 'reply_to' } }), 1);
    const edited = await prisma.record.findFirstOrThrow({
      where: { recordTypeKey: MESSAGE, currentVersion: { bodyText: 'Edited train schedule' } },
      select: {
        id: true,
        currentVersion: { select: { assets: true, metadata: true } },
        versions: true,
      },
    });
    assert.equal(edited.versions.length, 2);
    assert.equal(edited.currentVersion?.assets[0]?.mediaAssetId, asset.id);
    assert.doesNotMatch(
      JSON.stringify(edited.currentVersion.metadata),
      /Library\/Messages\/Attachments|maps\/Station/u
    );
    const original = edited.versions.find((v) => v.version === 1);
    assert.ok(original);
    const legacy = {
      chat_guids: ['example-chat'],
      attachments: [
        {
          guid: 'file-one',
          filename: '/Users/tester/Library/Messages/Attachments/map.pdf',
          name: 'maps/Station map.pdf',
        },
        { guid: 'file-two', filename: null, name: 'missing.png' },
      ],
    };
    await prisma.recordVersion.update({ where: { id: original.id }, data: { metadata: legacy } });
    const get = createGetService({ prisma });
    const record = await get({
      target: { ref: { id: edited.id } },
      version: original.version,
      format: 'json',
      include: { metadata: true, assets: true },
    });
    const passageRef = record.sections?.[0]?.passageRef;
    assert.ok(passageRef);
    const passage = await get({ target: { passageRef }, include: { metadata: true } });
    [record, passage].forEach((result) => {
      assert.deepEqual(result.version.metadata, {
        ...legacy,
        attachments: [
          { guid: 'file-one', filename: 'map.pdf', name: 'Station map.pdf' },
          legacy.attachments[1],
        ],
      });
    });
    assert.equal(record.related?.assets?.[0]?.id, asset.id);
    assert.equal((await ingest()).metrics.embeddings, 0);
    const moveMessage = async (sql: string) => {
      const messages = new DatabaseSync(path);
      messages.exec(sql);
      messages.close();
      stage(root);
      await ingest();
    };
    const chatsContainingEdit = () =>
      prisma.record.findMany({
        where: {
          recordTypeKey: 'apple_messages_chat_transcript',
          deletedAt: null,
          currentVersion: { bodyText: { contains: 'Edited train schedule' } },
        },
        select: { collection: { select: { externalId: true } } },
      });
    const [originalChat] = await chatsContainingEdit();
    await moveMessage(
      'CREATE TABLE original_join AS SELECT * FROM chat_message_join WHERE message_id=2; DELETE FROM chat_message_join WHERE message_id=2'
    );
    assert.deepEqual(await chatsContainingEdit(), [
      { collection: { externalId: 'apple_messages:unassigned' } },
    ]);
    await moveMessage('INSERT INTO chat_message_join SELECT * FROM original_join');
    assert.deepEqual(await chatsContainingEdit(), [originalChat]);
    await moveMessage(`INSERT INTO chat(guid,display_name,chat_identifier) VALUES ('SMS;-;example','Example SMS','example');
      INSERT INTO chat_message_join VALUES(last_insert_rowid(),2)`);
    const expectedChats = [originalChat.collection?.externalId, 'SMS;-;example'].sort();
    assert.deepEqual(
      (await chatsContainingEdit()).map((r) => r.collection?.externalId).sort(),
      expectedChats
    );
    const shared = await prisma.record.findFirstOrThrow({
      where: { recordTypeKey: MESSAGE, currentVersion: { bodyText: 'Edited train schedule' } },
    });
    assert.equal(
      await prisma.record.count({
        where: { recordTypeKey: MESSAGE, externalId: shared.externalId },
      }),
      1
    );
    assert.ok(shared.authorPersonId);
    assert.equal(
      await prisma.recordParticipant.count({
        where: {
          personId: shared.authorPersonId,
          roleKey: 'participant',
          record: {
            recordTypeKey: 'apple_messages_chat_transcript',
            deletedAt: null,
            currentVersion: { bodyText: { contains: 'Edited train schedule' } },
          },
        },
      }),
      2
    );
    assert.equal((await ingest()).metrics.embeddings, 0);
    const smsSpeaker = {
      personId: shared.authorPersonId,
      roleKey: 'participant',
      record: {
        recordTypeKey: 'apple_messages_chat_transcript',
        collection: { externalId: 'SMS;-;example' },
      },
    };
    // Simulate an interrupted participant write before importing a partial snapshot.
    await prisma.recordParticipant.deleteMany({ where: smsSpeaker });
    await moveMessage(`CREATE TABLE saved_message AS SELECT * FROM message WHERE rowid=2;
      DELETE FROM message WHERE rowid=2;
      INSERT INTO message(guid,text,date,is_from_me,handle_id) SELECT 'example-sms','Second SMS',date,0,(SELECT min(rowid) FROM handle) FROM saved_message;
      INSERT INTO chat_message_join SELECT ROWID,(SELECT ROWID FROM message WHERE guid='example-sms') FROM chat WHERE guid='SMS;-;example'`);
    assert.deepEqual(
      (await chatsContainingEdit()).map((r) => r.collection?.externalId).sort(),
      expectedChats
    );
    assert.equal(await prisma.recordParticipant.count({ where: smsSpeaker }), 1);
    await moveMessage(`INSERT INTO message SELECT * FROM saved_message;
      DELETE FROM chat_message_join WHERE message_id=2 AND chat_id=(SELECT rowid FROM chat WHERE guid='SMS;-;example')`);
    assert.deepEqual(await chatsContainingEdit(), [originalChat]);
    assert.equal(await prisma.recordParticipant.count({ where: smsSpeaker }), 0);
    assert.equal(
      await prisma.record.count({
        where: {
          recordTypeKey: 'apple_messages_chat_transcript',
          collection: { externalId: 'apple_messages:unassigned' },
          deletedAt: null,
        },
      }),
      0
    );
    assert.equal((await ingest()).metrics.embeddings, 0);
  } finally {
    await prisma.$disconnect();
    await scratch.drop();
    rmSync(root, { recursive: true, force: true });
  }
});
void test('a truncated typedstream length keeps the row available for raw inspection', () => {
  assert.equal(decodeAttributedBody(Buffer.from('NSString+')), undefined);
  assert.equal(
    decodeAttributedBody(Buffer.concat([Buffer.from('NSString+'), Buffer.from([0x82, 0xff])])),
    undefined
  );
});
