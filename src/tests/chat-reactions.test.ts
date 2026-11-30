import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveReactions, type ReactionTarget } from '../ingestion/chat-history/reactions';
import { foldTapbacks } from '../ingestion/apple-messages/reactions';
import { quotedStanzas, receiptReactions } from '../ingestion/whatsapp/message-fields';

const like = { emoji: '👍', actor: 'Maya Lindqvist', actorKey: 'maya', at: null };
const target: ReactionTarget = {
  chat: 'group',
  externalId: 'one',
  locator: 'page/1',
  parts: ['photos'],
  reactions: [like],
  coverage: 'list',
};
const previous = {
  parts: target.parts,
  effective: resolveReactions(target, undefined, new Set(), 'first'),
};

void test('intact comparable exports retire missing reactions while partial targets and absent accounts keep their history', () => {
  const absent = { ...target, reactions: [], coverage: 'omitted' as const };
  const actors = new Set(['maya']);
  assert.deepEqual(resolveReactions(absent, previous, actors, 'second'), []);
  for (const effective of [
    resolveReactions({ ...absent, parts: [] }, previous, actors, 'second'),
    resolveReactions(absent, previous, new Set(), 'second'),
    resolveReactions({ ...absent, coverage: 'unavailable' }, previous, actors, 'second'),
  ]) {
    assert.deepEqual(effective, [{ ...like, status: 'retained', snapshot: 'first' }]);
  }
  assert.deepEqual(resolveReactions(target, previous, actors, 'second'), [
    { ...like, status: 'observed', snapshot: 'second' },
  ]);
});

void test('an exact timestamp can restore a missing actor without laundering its provenance', () => {
  const at = '2020-01-01T00:00:00Z';
  const old = resolveReactions(
    { ...target, reactions: [{ ...like, at }] },
    undefined,
    new Set(),
    'first'
  );
  const unknown = { ...like, actor: null, actorKey: null, at };
  const compare = (reactions: typeof target.reactions) =>
    resolveReactions(
      { ...target, reactions },
      { parts: target.parts, effective: old },
      new Set(),
      'second'
    );
  assert.deepEqual(compare([unknown])[0], {
    ...like,
    at,
    status: 'observed',
    snapshot: 'second',
    actorSnapshot: 'first',
  });
  assert.deepEqual(compare([like])[0], {
    ...like,
    at,
    status: 'observed',
    snapshot: 'second',
    timeSnapshot: 'first',
  });
  assert.equal(compare([unknown, unknown]).filter((r) => r.actorKey === null).length, 2);
});

void test('tapback removal applies only to the actor, part and matching choice; an old removal cannot cancel a replacement', () => {
  const event = {
    id: 'one',
    target: 'parent',
    part: 'p:0/parent',
    actor: 'Maya',
    actorKey: 'maya',
    name: 'like',
    type: 2001,
    action: 'add' as const,
    at: null,
    chat: 'group',
  };
  const second = { ...event, id: 'two', part: 'p:1/parent' };
  const output = foldTapbacks([
    event,
    second,
    { ...event, id: 'three', type: 2000, name: 'love' },
    { ...event, id: 'four', action: 'remove', type: 3001 },
  ]);
  assert.deepEqual(
    output.map((r) => [r.part, r.emoji]),
    [
      ['p:0/parent', '❤️'],
      ['p:1/parent', '👍'],
    ]
  );
  assert.deepEqual(
    foldTapbacks([event, { ...event, id: 'cancel', action: 'remove', type: 3001 }]),
    []
  );
});

void test('WhatsApp quote fields may follow other fields and receipts retain unknown actors and incomplete coverage', () => {
  const field = (n: number, value: Buffer | string) => {
    const b = Buffer.from(value);
    return Buffer.concat([Buffer.from([n * 8 + 2, b.length]), b]);
  };
  assert.deepEqual(quotedStanzas(Buffer.concat([field(1, 'other'), field(5, 'stanza-1')])), [
    'stanza-1',
  ]);
  assert.deepEqual(quotedStanzas(Buffer.concat([field(5, 'stanza-2'), Buffer.from([255])])), [
    'stanza-2',
  ]);
  const named = field(
    1,
    Buffer.concat([field(2, 'example@lid'), field(3, '👍'), Buffer.from([32, 100])])
  );
  const anonymous = field(2, field(2, '❤️'));
  const receipt = receiptReactions(field(7, Buffer.concat([named, anonymous, field(9, 'future')])));
  assert.equal(receipt.complete, false);
  assert.deepEqual(
    receipt.reactions.map((r) => [r.emoji, r.actorKey]),
    [
      ['👍', 'example@lid'],
      ['❤️', null],
    ]
  );
  assert.deepEqual(receiptReactions(Buffer.from([58, 127])), { complete: false, reactions: [] });
});

import { createScratchDatabaseContext } from './support/scratch-database';
import { persistChatReactions } from '../ingestion/chat-history/reactions';
import { createGetService } from '../query/get-service';
import { getChatReactions } from '../query/chat-reactions';
import { createListRecordsService } from '../query/list-records-service';

void test('snapshot replay keeps one searchable target for an unambiguous redaction and preserves the older observation after a removal', async (t) => {
  const scratch = createScratchDatabaseContext('exomem_test_reaction_observations');
  const outcome = await scratch.provision();
  if (outcome.kind === 'skip') {
    t.skip(outcome.reason);
    return;
  }
  const db = scratch.createClient();
  try {
    const src = await db.source.create({
      data: { key: 'example', name: 'Example', categoryKey: 'chat' },
    });
    const c = await db.collection.create({
      data: { sourceId: src.id, collectionTypeKey: 'thread', externalId: 'group' },
    });
    const add = async (externalId: string) => {
      const r = await db.record.create({
        data: {
          sourceId: src.id,
          recordTypeKey: 'apple_message',
          externalId,
          collectionId: c.id,
          modality: 'TEXT',
        },
      });
      const v = await db.recordVersion.create({ data: { recordId: r.id, version: 1 } });
      await db.record.update({ where: { id: r.id }, data: { currentVersionId: v.id } });
      return r.id;
    };
    const rich = await add('rich'),
      intact = await add('intact');
    await add('blank');
    const one = { ...target, externalId: 'rich', author: 'robin', continuityKey: 'group/1' };
    const two = { ...target, externalId: 'intact', parts: ['text'] };
    const run = (snapshot: string, targets: ReactionTarget[]) =>
      persistChatReactions(db, {
        sourceId: src.id,
        recordType: 'apple_message',
        snapshot,
        targets,
        actorsByChat: new Map([['group', new Set(['maya'])]]),
        completeChats: new Set(['group']),
      });
    await run('first', [one, two]);
    const newer = [
      { ...one, externalId: 'blank', reactions: [], parts: [] },
      { ...two, reactions: [] },
    ];
    await run('second', newer);
    await run('first', [one, two]);
    await run('second', newer);
    assert.deepEqual((await getChatReactions(db, intact))?.items, []);
    assert.equal((await getChatReactions(db, intact, 'first'))?.items.length, 1);
    assert.equal((await getChatReactions(db, rich))?.items[0].status, 'retained');
    const result = await createListRecordsService({ prisma: db })({
      reaction: { emoji: '👍', actorKey: 'maya' },
    });
    assert.deepEqual(
      result.records.map((r) => r.id),
      [rich]
    );
    assert.equal(await db.chatReactionObservation.count(), 5);
    await assert.rejects(
      run('interrupted', [{ ...one, externalId: 'unimported', continuityKey: null }]),
      /targets are missing/
    );
    assert.equal(await db.chatReactionSnapshot.count(), 2);
    const scopedReplay = { ...two, coverage: 'unavailable' as const, reactions: [] };
    const completeReplay = { ...scopedReplay, coverage: 'omitted' as const };
    await run('second', [scopedReplay]);
    assert.equal((await getChatReactions(db, intact))?.items.length, 1);
    await run('second', [completeReplay]);
    await run('second', [scopedReplay]);
    assert.equal((await getChatReactions(db, intact))?.coverage, 'omitted');
    assert.deepEqual((await getChatReactions(db, intact))?.items, []);

    const event = await add('tapback');
    const hidden = await db.collection.create({
      data: { sourceId: src.id, collectionTypeKey: 'thread', externalId: 'hidden' },
    });
    await db.record.update({ where: { id: event }, data: { collectionId: hidden.id } });
    await run('events', [
      { ...two, coverage: 'events', reactions: [{ ...like, eventId: 'tapback' }] },
    ]);
    assert.equal((await getChatReactions(db, intact))?.items.length, 1);
    assert.equal((await getChatReactions(db, intact, undefined, [hidden.id]))?.items.length, 0);
    const get = createGetService({ prisma: db });
    const ref = { ref: { id: intact } };
    const exclude = { collectionIds: [hidden.id] };
    assert.deepEqual((await get({ target: ref, include: { metadata: true } })).record.metadata, {
      has_reactions: true,
    });
    assert.deepEqual(
      (await get({ target: ref, include: { metadata: true }, exclude })).record.metadata,
      { has_reactions: false }
    );
    const listFlag = (value: boolean, collectionIds: string[] = []) =>
      createListRecordsService({ prisma: db })({
        filter: {
          metadata: [{ path: 'record.has_reactions', op: 'eq', value }],
          exclude: { collectionIds },
        },
      });
    assert.ok((await listFlag(true)).records.some((r) => r.id === intact));
    assert.ok(!(await listFlag(true, [hidden.id])).records.some((r) => r.id === intact));
    assert.ok((await listFlag(false, [hidden.id])).records.some((r) => r.id === intact));
    await db.record.update({ where: { id: intact }, data: { metadata: { has_reactions: false } } });
    await run('first', [one, two]);
    assert.deepEqual((await db.record.findUniqueOrThrow({ where: { id: intact } })).metadata, {
      has_reactions: true,
    });
    const listed = await createListRecordsService({ prisma: db })({
      filter: { exclude: { collectionIds: [hidden.id] } },
      reaction: {},
    });
    assert.ok(!listed.records.some((r) => r.id === intact));
    await db.record.update({ where: { id: event }, data: { deletedAt: new Date() } });
    assert.deepEqual((await getChatReactions(db, intact))?.items, []);
    const opened = await get({ target: ref, include: { metadata: true, reactions: true } });
    assert.deepEqual(opened.related?.reactions?.items, []);
    assert.deepEqual(opened.record.metadata, { has_reactions: false });
    const historical = await get({
      target: ref,
      include: { metadata: true, reactionSnapshot: 'first' },
    });
    assert.equal(historical.related?.reactions?.items.length, 1);
    assert.deepEqual(historical.record.metadata, { has_reactions: false });
    assert.ok(!(await listFlag(true)).records.some((r) => r.id === intact));
    const active = await createListRecordsService({ prisma: db })({ reaction: {} });
    assert.ok(!active.records.some((r) => r.id === intact));
  } finally {
    await db.$disconnect();
    await scratch.drop();
  }
});

void test('an author losing message contents protects their reactions only in that chat', async () => {
  const scratch = createScratchDatabaseContext('exomem_test_reaction_chats_' + String(process.pid));
  await scratch.provisionOrThrow();
  const db = scratch.createClient();
  try {
    const source = await db.source.create({
      data: { key: 'example', name: 'Example', categoryKey: 'chat' },
    });
    const original = [
      { ...target, externalId: 'photo', author: 'maya' },
      { ...target, externalId: 'clip', author: 'maya' },
      { ...target, externalId: 'group-note', author: 'robin' },
      { ...target, externalId: 'direct-note', chat: 'direct', author: 'maya' },
    ];
    const chats = ['group', 'direct'];
    const actorsByChat = new Map(chats.map((chat) => [chat, new Set(['maya', 'robin'])]));
    const collections = await Promise.all(
      chats.map((chat) =>
        db.collection.create({
          data: { sourceId: source.id, externalId: chat, collectionTypeKey: 'thread' },
        })
      )
    );
    const records = await Promise.all(
      original.map((entry) =>
        db.record.create({
          data: {
            sourceId: source.id,
            externalId: entry.externalId,
            recordTypeKey: 'messenger_message',
            collectionId: collections.find((c) => c.externalId === entry.chat)?.id,
            modality: 'TEXT',
          },
        })
      )
    );
    const run = (snapshot: string, targets: readonly ReactionTarget[]) =>
      persistChatReactions(db, {
        sourceId: source.id,
        recordType: 'messenger_message',
        snapshot,
        targets,
        actorsByChat,
        completeChats: new Set(targets.map((entry) => entry.chat)),
      });
    const changed = original.map((entry) => ({
      ...entry,
      reactions: [],
      parts: entry.author === 'maya' && entry.chat === 'group' ? [] : entry.parts,
    }));
    await run('older', original);
    await run('newer', changed);
    assert.equal((await getChatReactions(db, records[2].id))?.items[0]?.status, 'retained');
    assert.deepEqual((await getChatReactions(db, records[3].id))?.items, []);
    await run(
      'newer',
      changed.filter((entry) => entry.chat === 'direct')
    );
    assert.deepEqual((await getChatReactions(db, records[3].id))?.items, []);
  } finally {
    await db.$disconnect();
    await scratch.drop();
  }
});

void test('count snapshots retire absent choices only on comparable targets', () => {
  const empty = { ...target, coverage: 'counts' as const, reactions: [] };
  assert.deepEqual(resolveReactions(empty, previous, new Set(), 'second'), []);
  assert.deepEqual(
    resolveReactions({ ...empty, parts: [] }, previous, new Set(), 'second'),
    previous.effective.map((reaction) => ({ ...reaction, status: 'retained' }))
  );
});

void test('an unresolved custom choice preserves earlier custom evidence while retiring absent ordinary and paid choices', () => {
  const prior = {
    ...target,
    reactions: [like, { ...like, emoji: 'paid' }, { ...like, emoji: 'custom_emoji:1001' }],
  };
  const next: ReactionTarget = {
    ...target,
    coverage: 'counts',
    unresolvedChoicePrefix: 'custom_emoji:',
    reactions: [
      {
        ...like,
        actor: null,
        actorKey: null,
        emoji: 'custom_emoji:unresolved:example',
        unattributedCount: 2,
      },
    ],
  };
  const current = resolveReactions(
    next,
    { parts: target.parts, effective: resolveReactions(prior, undefined, new Set(), 'first') },
    new Set(),
    'second'
  );
  assert.deepEqual(
    current.map((r) => [r.emoji, r.status]),
    [
      ['custom_emoji:unresolved:example', 'observed'],
      ['custom_emoji:1001', 'retained'],
    ]
  );
});
