import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { runIngestion } from '../ingestion/core/run-ingestion';
import { loadInstagramExport, parseInstagramPage } from '../ingestion/instagram/archive';
import { instagramIngestor } from '../ingestion/instagram/ingester';
import { buildInstagramThreads } from '../ingestion/instagram/transform';
import {
  createVectorizationFromConfig,
  DEFAULT_EMBEDDING_POLICY,
} from '../ingestion/vectorization';
import { createGetService } from '../query/get-service';
import { createSearchService } from '../query/search-service';
import { createScratchDatabaseContext } from './support/scratch-database';

const stamp = 1700000000000;
const earlier = {
  sender_name: 'Robin Halden',
  timestamp_ms: stamp,
  content: 'A blue map of the winter garden.',
};
const recent = {
  sender_name: 'Maya Lindqvist',
  timestamp_ms: stamp + 1000,
  share: {
    link: 'https://example.com/map',
    share_text: 'The harbor route',
    profile_share_name: 'Map club',
  },
};
const threadPath = 'message_requests/example_10000000000101';
const page = (path: string, messages: readonly unknown[], index = 1) => ({
  entry: `your_instagram_activity/messages/${path}/message_${index}.json`,
  text: JSON.stringify({
    title: 'Map club',
    thread_path: path,
    is_still_participant: true,
    participants: [{ name: 'Robin Halden' }, { name: 'Maya Lindqvist' }],
    messages,
    example_future_field: { preserved: true },
  }),
});
type Entry = ReturnType<typeof page>;

async function zip(directory: string, name: string, entries: readonly Entry[]) {
  const staging = await mkdtemp(join(tmpdir(), 'instagram-pages-'));
  try {
    await Promise.all(
      entries.map(async ({ entry, text }) => {
        await mkdir(dirname(join(staging, entry)), { recursive: true });
        await writeFile(join(staging, entry), text);
      })
    );
    execFileSync('zip', ['-q', join(directory, name), ...entries.map((e) => e.entry)], {
      cwd: staging,
    });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

void test('Instagram distinguishes simultaneous media and preserves repeated sends across pages', () => {
  const photo = (id: string) => ({
    sender_name: 'Robin Halden',
    timestamp_ms: stamp,
    photos: [{ uri: `photos/${id}.jpg`, creation_timestamp: stamp / 1000 }],
  });
  const firstPhoto = photo('10000000000101');
  const secondPhoto = photo('10000000000102');
  const parsed = (entries: readonly Entry[]) =>
    buildInstagramThreads(entries.map((e) => parseInstagramPage(e.entry, e.text, 'part.zip')))[0]
      .messages;
  const one = parsed([page(threadPath, [secondPhoto, earlier, earlier, firstPhoto])]);
  const two = parsed([
    page(threadPath, [firstPhoto, earlier]),
    page(threadPath, [earlier, secondPhoto], 2),
  ]);
  assert.equal(new Set(one.map((m) => m.sourceMessageKey)).size, 4);
  const identifiers = (messages: typeof one) =>
    messages.map((m) => [m.sourceMessageKey, m.sourceOrderKey, m.payload.photos?.[0]?.uri]).sort();
  assert.deepEqual(identifiers(two), identifiers(one));
  const wrong = page(threadPath, []);
  const wrapped = 'export/' + wrong.entry;
  const located = parseInstagramPage(wrapped, wrong.text, 'part.zip');
  assert.equal(located.rawItem.sourcePath, wrong.entry);
  assert.deepEqual(located.rawItem.metadata, { zip_entry: wrapped });
  assert.throws(
    () => parseInstagramPage(wrong.entry.replace('instagram', 'facebook'), wrong.text, 'fb.zip'),
    /Expected an Instagram/
  );
  assert.throws(
    () => parseInstagramPage(wrong.entry, page('inbox/10000000000101', []).text, 'part.zip'),
    /thread_path/
  );
});

void test('Instagram decodes UTF-8 byte escapes before whitespace normalization and preserves intact Unicode', () => {
  const unicode = '📠 — 海';
  const escaped = Buffer.from(unicode, 'utf8').toString('latin1');
  const fixture = page(
    threadPath,
    [escaped, unicode, 'Málaga'].map((content) => ({ ...earlier, content }))
  );
  const [thread] = buildInstagramThreads([
    parseInstagramPage(fixture.entry, fixture.text, 'part.zip'),
  ]);
  assert.deepEqual(
    thread.messages.map((msg) => msg.normalizedContent),
    ['Málaga', unicode, unicode]
  );
  assert.equal(thread.messages[2].rawContent, escaped);
});

void test('Instagram imports split parts, repairs an interrupted import and keeps earlier messages searchable', async () => {
  const scratch = createScratchDatabaseContext('exomem_test_instagram_' + String(process.pid));
  await scratch.provisionOrThrow();
  const prisma = scratch.createClient();
  const directory = await mkdtemp(join(tmpdir(), 'instagram-export-'));
  const { service } = createVectorizationFromConfig({
    backendType: 'deterministic',
    modelKey: 'deterministic_hash_v1',
    dimensions: 384,
    batchSize: 4,
    concurrency: 1,
    ...DEFAULT_EMBEDDING_POLICY,
  });
  const run = (dryRun = false, embedding = service) =>
    runIngestion(
      prisma,
      instagramIngestor(embedding, scratch.createClient),
      { sourceDirectoryPath: directory, modelKey: embedding.provider.modelKey },
      { inputPath: directory, dryRun }
    );
  const group = 'inbox/10000000000102';
  try {
    const older = page(threadPath, [earlier], 2);
    const fb = { ...older, entry: older.entry.replace('instagram', 'facebook') };
    await zip(directory, 'facebook.zip', [fb]);
    await assert.rejects(loadInstagramExport(directory), /No Instagram message JSON/);
    await zip(directory, 'one.zip', [page(threadPath, [recent]), older]);
    const audio = {
      sender_name: 'Jonas Berg',
      timestamp_ms: stamp,
      audio_files: [{ uri: 'audio/a.mp4' }],
    };
    const profile = {
      entry: 'personal_information/personal_information/personal_information.json',
      text: JSON.stringify({
        profile_user: [
          {
            string_map_data: {
              Name: { value: 'Robin Halden' },
              Username: { value: 'robin_example' },
            },
          },
        ],
      }),
    };
    const owner = await prisma.person.create({
      data: { displayName: 'Robin Halden', isPrimaryUser: true },
    });
    await zip(directory, 'two.zip', [older, page(group, [audio])]);
    await zip(directory, 'conflict.zip', [page(threadPath, [earlier])]);
    await assert.rejects(run(), /Conflicting copies/);
    await rm(join(directory, 'conflict.zip'));
    assert.equal((await run(true)).metrics.messageCount, 3);
    assert.equal(await prisma.record.count(), 0);
    await assert.rejects(
      run(false, {
        ...service,
        vectorize: () => Promise.reject(new Error('test interruption')),
      }),
      /test interruption/
    );
    await run();
    const priorOwner = await prisma.personIdentity.findFirstOrThrow({
      where: { displayName: 'Robin Halden' },
    });
    assert.notEqual(priorOwner.personId, owner.id);
    await zip(directory, 'two.zip', [profile]);
    await run();
    const revisedOwner = await prisma.personIdentity.findUniqueOrThrow({
      where: { id: priorOwner.id },
    });
    assert.equal(revisedOwner.personId, owner.id);
    assert.equal(
      await prisma.collectionMember.count({ where: { personId: priorOwner.personId } }),
      0
    );
    assert.equal(
      await prisma.recordParticipant.count({ where: { personId: priorOwner.personId } }),
      0
    );
    assert.ok(await prisma.recordParticipant.count({ where: { personId: owner.id } }));
    const source = await prisma.source.findUniqueOrThrow({ where: { key: 'instagram' } });
    const where = { sourceId: source.id, recordTypeKey: 'messenger_message' };
    const stored = await prisma.record.findMany({
      where,
      include: {
        currentVersion: { include: { recordVersionRawItems: { include: { rawItem: true } } } },
        authorPerson: true,
        participants: true,
      },
    });
    assert.equal(stored.length, 3);
    assert.ok(stored.every((r) => r.participants.some((p) => p.roleKey === 'author')));
    assert.equal(
      stored.find((r) => r.currentVersion?.bodyText === earlier.content)?.authorPerson
        ?.isPrimaryUser,
      true
    );
    assert.equal(
      stored.find((r) => r.authorPerson?.displayName === 'Jonas Berg')?.currentVersion?.bodyText,
      null
    );
    const shared = stored.find((r) => r.currentVersion?.bodyText?.includes('harbor route'));
    assert.ok(shared?.currentVersion);
    assert.equal(shared.currentVersion.recordVersionRawItems.length, 2);
    assert.ok(
      shared.currentVersion.recordVersionRawItems.some(
        ({ rawItem }) =>
          rawItem.rawTypeKey === 'instagram_thread_page_json' &&
          JSON.stringify(rawItem.payloadJson).includes('example_future_field')
      )
    );
    const counts = async () =>
      Promise.all([
        prisma.recordVersion.count(),
        prisma.rawItem.count(),
        prisma.textChunk.count(),
        prisma.chunkEmbedding.count(),
        prisma.recordVersionRawItem.count(),
      ]);
    const before = await counts();
    assert.equal((await run()).metrics.embeddingCount, 0);
    assert.deepEqual(await counts(), before);

    await Promise.all(['one.zip', 'two.zip'].map((name) => rm(join(directory, name))));
    const changed = {
      ...recent,
      reactions: [{ actor: 'Robin Halden', reaction: '👍', timestamp: stamp / 1000 }],
    };
    await zip(directory, 'new.zip', [page('inbox/renamed_10000000000101', [changed])]);
    await run(false, {
      ...service,
      vectorize: () =>
        Promise.reject(
          new Error('Only reaction metadata changed; expected to reuse text embeddings.')
        ),
    });
    const openedReaction = await createGetService({ prisma })({
      target: { ref: { id: shared.id } },
      include: { reactions: true },
    });
    assert.equal(openedReaction.related?.reactions?.items[0].emoji, '👍');
    assert.equal(await prisma.record.count({ where }), 3);
    const revised = await prisma.record.findUniqueOrThrow({ where: { id: shared.id } });
    assert.ok(revised.currentVersionId && shared.currentVersionId);
    assert.notEqual(revised.currentVersionId, shared.currentVersionId);
    assert.equal(
      await prisma.textChunkSource.count({
        where: { sourceRecordVersionId: shared.currentVersionId },
      }),
      0
    );
    assert.ok(
      await prisma.textChunkSource.count({
        where: { sourceRecordVersionId: revised.currentVersionId },
      })
    );
    const search = await createSearchService({ prisma, vectorizationService: service })({
      query: 'winter garden',
      mode: 'hybrid',
      filter: { sourceKeys: ['instagram'] },
    });
    const hit = search.hits[0];
    assert.ok(hit.passages[0]);
    const opened = await createGetService({ prisma })({
      target: { passageRef: hit.passages[0].passageRef },
      format: 'markdown',
    });
    assert.ok(opened.text?.includes(earlier.content));
    const versions = await prisma.recordVersion.count();
    const chunk = await prisma.textChunk.findFirstOrThrow();
    await prisma.chunkEmbedding.deleteMany({ where: { textChunkId: chunk.id } });
    assert.equal((await run()).metrics.embeddingCount, 1);
    assert.equal(await prisma.recordVersion.count(), versions);
  } finally {
    await prisma.$disconnect();
    await scratch.drop();
    await rm(directory, { recursive: true, force: true });
  }
});
