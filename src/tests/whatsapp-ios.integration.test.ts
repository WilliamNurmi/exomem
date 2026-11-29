import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { runIngestion } from '../ingestion/core/run-ingestion';
import { MESSENGER_DERIVATION } from '../ingestion/facebook-messenger/ingester';
import { createIngestParameterReader, readIngestVectorization } from '../scripts/ingest-parameters';
import { findSnapshot, loadSnapshot } from '../ingestion/whatsapp/snapshot';
import { readWhatsAppHistory } from '../ingestion/whatsapp/read';
import { whatsAppBackupIngestor } from '../ingestion/whatsapp/ingester';
import { createExomemQueryServices } from '../query';
import { createVectorizationFromConfig } from '../ingestion/vectorization';
import { getChatReactions } from '../query/chat-reactions';
import { createAssetService } from '../query/asset-service';
import { createScratchDatabaseContext } from './support/scratch-database';

const DOMAIN = 'AppDomainGroup-group.net.whatsapp.WhatsApp.shared';
const GROUP = [10000000000101, 'g.us'].join('@');
const ROBIN = [10000000000102, 's.whatsapp.net'].join('@');
const MAYA = [10000000000103, 's.whatsapp.net'].join('@');
const STANZA = '10000000000000000000';
const PHOTO = 'synthetic image bytes';
const makeBackup = (root: string) => {
  const backup = join(root, 'backup');
  mkdirSync(backup);
  writeFileSync(
    join(backup, 'Manifest.plist'),
    '<plist version="1.0"><dict><key>IsEncrypted</key><false/></dict></plist>'
  );
  writeFileSync(
    join(backup, 'Status.plist'),
    '<plist version="1.0"><dict><key>SnapshotState</key><string>finished</string></dict></plist>'
  );
  const manifest = new DatabaseSync(join(backup, 'Manifest.db'));
  manifest.exec(
    'CREATE TABLE Files (fileID TEXT, domain TEXT, relativePath TEXT, flags INTEGER, file BLOB)'
  );
  const add = (name: string, domain = DOMAIN) => {
    const id = createHash('sha1')
      .update(domain + '-' + name)
      .digest('hex');
    const dir = join(backup, id.slice(0, 2));
    mkdirSync(dir, { recursive: true });
    manifest.prepare('INSERT INTO Files VALUES (?, ?, ?, 1, NULL)').run(id, domain, name);
    return join(dir, id);
  };
  writeFileSync(add('Message/photo.jpg'), PHOTO);
  writeFileSync(add('Documents/other.txt', 'OtherDomain'), 'unrelated');
  const chatPath = add('ChatStorage.sqlite');
  const db = new DatabaseSync(chatPath);
  db.exec(`CREATE TABLE ZWACHATSESSION (Z_PK INTEGER PRIMARY KEY,ZCONTACTJID TEXT,ZPARTNERNAME TEXT);
    CREATE TABLE ZWAGROUPMEMBER(Z_PK INTEGER PRIMARY KEY,ZMEMBERJID TEXT,ZCHATSESSION INTEGER,ZCONTACTNAME TEXT);
    CREATE TABLE ZWAMESSAGE (Z_PK INTEGER PRIMARY KEY,ZCHATSESSION INTEGER,ZGROUPMEMBER INTEGER,ZISFROMME INTEGER,ZMESSAGEDATE REAL,ZSTANZAID TEXT,ZTEXT TEXT,ZMESSAGETYPE INTEGER,ZPARENTMESSAGE INTEGER);
    CREATE TABLE ZWAMEDIAITEM(ZMESSAGE INTEGER,ZMEDIALOCALPATH TEXT,ZTITLE TEXT);
    INSERT INTO ZWACHATSESSION VALUES(1,'${GROUP}','Trip'),(2,'${ROBIN}','Robin');
    INSERT INTO ZWAGROUPMEMBER VALUES(1,'${ROBIN}',1,'Alex Example'),(2,'${MAYA}',1,'Alex Example');
    INSERT INTO ZWAMESSAGE VALUES (1,1,1,0,1000000,'${STANZA}A','Meet at the station',0,NULL),
    (2,1,2,0,1000060,'${STANZA}B','The timetable',1,1),(3,2,NULL,1,1000120,'${STANZA}C','I will be there',0,NULL);
    INSERT INTO ZWAMEDIAITEM VALUES(2,'photo.jpg','Platform map'),(3,'later.jpg','Second photo');`);
  db.exec(`CREATE TABLE ZWAMESSAGEDATAITEM(ZMESSAGE INTEGER,ZTITLE TEXT,ZCONTENT1 TEXT,ZTHUMBNAILPATH TEXT);
    INSERT INTO ZWAMESSAGEDATAITEM VALUES(2,'Station map','https://example.com/station','photo.jpg');`);
  db.exec(
    'ALTER TABLE ZWAGROUPMEMBER ADD COLUMN ZISACTIVE INTEGER DEFAULT 1; CREATE TABLE ZWAMESSAGEINFO (ZMESSAGE INTEGER, ZRECEIPTINFO BLOB)'
  );
  const field = (tag: number, item: Buffer) =>
    Buffer.concat([Buffer.from([tag * 8 + 2, item.length]), item]);
  const reaction = (jid: string) =>
    field(1, Buffer.concat([field(2, Buffer.from(jid)), field(3, Buffer.from('👍'))]));
  db.prepare('INSERT INTO ZWAMESSAGEINFO VALUES (1, ?)').run(
    field(7, Buffer.concat([reaction(ROBIN), reaction(MAYA)]))
  );
  const calls = new DatabaseSync(add('CallHistory.sqlite'));
  calls.exec(`CREATE TABLE ZWAAGGREGATECALLEVENT(Z_PK INTEGER,ZINCOMING INTEGER,ZMISSED INTEGER,ZVIDEO INTEGER);
    CREATE TABLE ZWACDCALLEVENT(Z_PK INTEGER,ZCALLIDSTRING TEXT,ZDATE REAL,Z1CALLEVENTS INTEGER);
    CREATE TABLE ZWACDCALLEVENTPARTICIPANT(Z1PARTICIPANTS INTEGER,ZJIDSTRING TEXT);
    INSERT INTO ZWAAGGREGATECALLEVENT VALUES(1,1,1,1);
    INSERT INTO ZWACDCALLEVENT VALUES(1,'10000000000101',1000200,1);
    INSERT INTO ZWACDCALLEVENTPARTICIPANT VALUES(1,'${ROBIN}');`);
  calls.close();
  const statuses = new DatabaseSync(add('statusDB/Status.sqlite'));
  statuses.exec(`CREATE TABLE status(row_id INTEGER,uuid TEXT,sender_user_jid TEXT,timestamp REAL,text_data TEXT,type INTEGER);
    INSERT INTO status VALUES(1,'10000000000101','${MAYA}',1000300,'Waiting for the train.',0);`);
  statuses.close();
  db.close();
  manifest.close();
  return { backup, chatPath };
};

void test('Finder snapshot stages only WhatsApp and converges after overlapping backups', async () => {
  const scratch = createScratchDatabaseContext('exomem_test_whatsapp_ios');
  await scratch.provisionOrThrow();
  const prisma = scratch.createClient();
  const root = mkdtempSync(join(tmpdir(), 'exomem-wa-test-'));
  try {
    const { backup, chatPath } = makeBackup(root);
    const stage = () =>
      execFileSync('python3', ['src/scripts/export-whatsapp-ios.py', backup], {
        env: { ...process.env, DATA_DIR: root },
      });
    stage();
    const sourceDirectoryPath = join(root, 'whatsapp');
    const latest = findSnapshot(sourceDirectoryPath);
    assert.ok(latest);
    const firstReceipt = await loadSnapshot(latest);
    const photo = firstReceipt.files.get('Message/photo.jpg');
    assert.ok(photo);
    const damaged = Buffer.alloc(photo.size, 0);
    writeFileSync(photo.storagePath, damaged);
    await assert.rejects(loadSnapshot(latest), /pnpm export:whatsapp/u);
    stage();
    assert.equal(readFileSync(photo.storagePath, 'utf8'), PHOTO);
    const archivedPath = join(
      sourceDirectoryPath,
      'ios',
      'snapshots',
      firstReceipt.checksum + '.json'
    );
    assert.doesNotMatch(
      readFileSync(join(sourceDirectoryPath, 'ios', 'snapshot.json'), 'utf8'),
      /other\.txt/u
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
      sourceDirectoryPath,
      ...MESSENGER_DERIVATION,
      batchSize: 50,
      chunkRefreshMode: 'changed' as const,
      vectorization: readIngestVectorization(read),
      profile: false,
    };
    const ingest = (dryRun = false) =>
      runIngestion(prisma, whatsAppBackupIngestor, config, {
        dryRun,
        inputPath: sourceDirectoryPath,
      });
    await ingest(true);
    assert.equal(await prisma.record.count(), 0);
    await prisma.$executeRawUnsafe(
      "CREATE FUNCTION test_interrupt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic interruption'; END $$"
    );
    await prisma.$executeRawUnsafe(
      'CREATE TRIGGER test_interrupt BEFORE INSERT ON text_chunks FOR EACH STATEMENT EXECUTE FUNCTION test_interrupt()'
    );
    await assert.rejects(ingest(), /synthetic interruption/u);
    const interruptedVersionCount = await prisma.recordVersion.count();
    assert.ok(interruptedVersionCount > 0);
    await prisma.$executeRawUnsafe('DROP TRIGGER test_interrupt ON text_chunks');
    await ingest();
    assert.equal(await prisma.recordVersion.count(), interruptedVersionCount);
    assert.equal(
      await prisma.recordVersion.count({ where: { ingestionRun: { status: 'FAILED' } } }),
      0
    );
    assert.equal(await prisma.record.count({ where: { recordTypeKey: 'whatsapp_message' } }), 3);
    const call = await prisma.record.findFirstOrThrow({
      where: { recordTypeKey: 'whatsapp_call' },
      select: { currentVersion: true, occurredAt: true, authorIdentity: true },
    });
    assert.equal(call.currentVersion?.bodyText, 'Missed video call');
    assert.equal(call.authorIdentity?.externalId, ROBIN);
    assert.equal(call.occurredAt?.getTime(), Date.UTC(2001, 0, 1) + 1000200000);
    const status = await prisma.record.findFirstOrThrow({
      where: { recordTypeKey: 'whatsapp_status' },
      include: { currentVersion: true },
    });
    assert.equal(status.currentVersion?.bodyText, 'Waiting for the train.');
    const initialVersions = await prisma.recordVersion.count();
    const asset = await prisma.mediaAsset.findFirstOrThrow();
    assert.equal(
      (await createAssetService({ prisma })({ assetId: asset.id })).bytes.toString(),
      PHOTO
    );
    assert.equal(await prisma.recordRelation.count({ where: { relationTypeKey: 'reply_to' } }), 1);
    assert.equal(await prisma.personIdentity.count({ where: { displayName: 'Alex Example' } }), 2);
    assert.equal((await ingest()).metrics.embeddingCount, 0);
    assert.equal(await prisma.recordVersion.count(), initialVersions);
    const reacted = await prisma.record.findFirstOrThrow({
      where: { currentVersion: { bodyText: 'Meet at the station' } },
    });
    assert.equal((await getChatReactions(prisma, reacted.id))?.items.length, 2);
    const withdrawn = new DatabaseSync(chatPath);
    withdrawn.exec(
      "UPDATE ZWAMESSAGEINFO SET ZRECEIPTINFO=X'3a00'; UPDATE ZWAGROUPMEMBER SET ZISACTIVE=0 WHERE Z_PK=2"
    );
    withdrawn.close();
    stage();
    await ingest();
    assert.deepEqual(
      (await getChatReactions(prisma, reacted.id))?.items.map((r) => [r.actorKey, r.status]),
      [[MAYA, 'retained']]
    );
    const db = new DatabaseSync(chatPath);
    db.exec(
      "UPDATE ZWACHATSESSION SET ZPARTNERNAME='Train trip' WHERE Z_PK=1; DELETE FROM ZWAMESSAGE WHERE Z_PK=1; UPDATE ZWAMESSAGE SET Z_PK=20,ZTEXT='Updated timetable' WHERE Z_PK=2; UPDATE ZWAMEDIAITEM SET ZMESSAGE=20 WHERE ZMESSAGE=2; UPDATE ZWAMESSAGEDATAITEM SET ZMESSAGE=20 WHERE ZMESSAGE=2;"
    );
    db.close();
    const manifest = new DatabaseSync(join(backup, 'Manifest.db'));
    manifest.prepare('DELETE FROM Files WHERE relativePath = ?').run('Message/photo.jpg');
    const laterFileId = createHash('sha1')
      .update(DOMAIN + '-Message/later.jpg')
      .digest('hex');
    const laterDir = join(backup, laterFileId.slice(0, 2));
    mkdirSync(laterDir, { recursive: true });
    writeFileSync(join(laterDir, laterFileId), 'synthetic second photo');
    manifest
      .prepare('INSERT INTO Files VALUES(?,?,?,1,NULL)')
      .run(laterFileId, DOMAIN, 'Message/later.jpg');
    manifest.close();
    stage();
    assert.equal(findSnapshot(archivedPath), archivedPath);
    const archived = await readWhatsAppHistory(await loadSnapshot(archivedPath));
    assert.ok(archived.events.some((event) => event.text === 'Meet at the station'));
    writeFileSync(photo.storagePath, damaged);
    await ingest();
    assert.equal(
      await prisma.recordVersionAsset.count({
        where: {
          mediaAssetId: asset.id,
          recordVersion: { currentForRecord: { isNot: null } },
        },
      }),
      0
    );
    writeFileSync(photo.storagePath, PHOTO);
    await ingest();
    assert.equal(await prisma.recordRelation.count({ where: { relationTypeKey: 'reply_to' } }), 1);
    assert.equal(
      await prisma.recordVersionAsset.count({
        where: { recordVersion: { currentForRecord: { isNot: null } } },
      }),
      3
    );
    assert.equal(await prisma.record.count({ where: { recordTypeKey: 'whatsapp_message' } }), 3);
    const group = await prisma.collection.findFirstOrThrow({ where: { externalId: GROUP } });
    assert.equal(group.title, 'Train trip');
    const active = await prisma.record.findFirstOrThrow({
      where: { collectionId: group.id, recordTypeKey: 'whatsapp_chat_transcript' },
      select: {
        currentVersion: {
          select: {
            bodyText: true,
            textChunks: { select: { text: true, embeddings: { select: { id: true } } } },
          },
        },
      },
    });
    assert.match(active.currentVersion?.bodyText ?? '', /example\.com\/station/u);
    assert.match(active.currentVersion?.bodyText ?? '', /Meet at the station/u);
    assert.match(active.currentVersion?.bodyText ?? '', /Updated timetable/u);
    assert.ok(
      active.currentVersion?.textChunks.some(
        (c) => c.text.includes('Updated timetable') && c.embeddings.length > 0
      )
    );
    const services = createExomemQueryServices({
      prisma,
      serverVersion: 'test',
      vectorizationService: createVectorizationFromConfig(config.vectorization.backend).service,
    });
    const search = await services.search({
      query: 'Updated timetable',
      mode: 'hybrid',
      filter: { sourceKeys: ['whatsapp'] },
      topK: 3,
    });
    const hit = search.hits.find((candidate) => candidate.record.collectionId === group.id);
    assert.ok(hit);
    const excerpt = await services.get({
      target: { passageRef: hit.passages[0].passageRef },
      textView: 'rendered',
    });
    assert.match(excerpt.text ?? '', /Updated timetable/u);
    const reply = await prisma.recordRelation.findFirstOrThrow({
      where: { relationTypeKey: 'reply_to' },
    });
    const context = await services.expand({
      ref: { id: reply.fromRecordId },
      temporalContext: { withinCollection: true, before: 2, after: 2 },
    });
    assert.ok(context.temporal?.before.length);
    assert.equal((await ingest()).metrics.embeddingCount, 0);
    const collisions = new DatabaseSync(chatPath);
    collisions.exec(`INSERT INTO ZWAMESSAGE (Z_PK,ZCHATSESSION,ZISFROMME,ZMESSAGEDATE,ZMESSAGETYPE)
      VALUES (31,1,1,1000300,6),(32,1,1,1000300,6)`);
    collisions.close();
    stage();
    await ingest();
    const fallbackRows = await prisma.record.findMany({
      where: { recordTypeKey: 'whatsapp_message', currentVersion: { bodyText: 'Chat event' } },
    });
    assert.equal(new Set(fallbackRows.map((r) => r.externalId)).size, 2);
    assert.equal((await ingest()).metrics.embeddingCount, 0);
    assert.equal(await prisma.record.count({ where: { recordTypeKey: 'whatsapp_message' } }), 5);
  } finally {
    await prisma.$disconnect();
    await scratch.drop();
    rmSync(root, { recursive: true, force: true });
  }
});
