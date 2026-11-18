import { strict as assert } from 'node:assert';
import test from 'node:test';

import { parseRoamGraph } from '../ingestion/roam/parse';
import { deriveRoamGraphRelations } from '../ingestion/roam/transform';
import { validateRoamExportShape } from '../ingestion/roam/validation';

void test('deriveRoamGraphRelations emits outline + ref/embed relations and placeholders', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_target',
        title: 'Target',
        'edit-time': 1700000000000,
      },
      {
        uid: 'page_home',
        title: 'Home',
        'edit-time': 1700000000001,
        children: [
          {
            uid: 'block_1',
            string:
              '[Alias]([[Target]]) ((block_2)) {{embed: ((missing_b))}}',
            'edit-time': 1700000000002,
            refs: [{ uid: 'page_target' }, { uid: 'block_2' }, { uid: 'missing_b' }],
            ':block/refs': [
              { ':block/uid': 'page_target' },
              { ':block/uid': 'block_2' },
              { ':block/uid': 'missing_b' },
            ],
            children: [
              {
                uid: 'block_2',
                string: 'Child content',
                'edit-time': 1700000000003,
              },
            ],
          },
        ],
      },
    ],
    'fixture.json',
  );
  const parsed = parseRoamGraph(pages, {});
  const derived = deriveRoamGraphRelations({
    pages: parsed.pages,
    blocks: parsed.blocks,
  });

  const relationKeys = derived.relations
    .map((relation) => `${relation.fromUid}:${relation.relationType}:${relation.toUid}`)
    .sort();

  assert.ok(relationKeys.includes('page_home:outline_parent:block_1'));
  assert.ok(relationKeys.includes('block_1:outline_parent:block_2'));
  assert.ok(relationKeys.includes('block_1:ref_page:page_target'));
  assert.ok(relationKeys.includes('block_1:ref_block:block_2'));
  assert.ok(relationKeys.includes('block_1:embed_block:missing_b'));

  const refPageRelation = derived.relations.find(
    (relation) =>
      relation.fromUid === 'block_1' &&
      relation.relationType === 'ref_page' &&
      relation.toUid === 'page_target',
  );

  assert.ok(refPageRelation);
  assert.ok(
    Array.isArray(refPageRelation.metadata.alias_labels) &&
      refPageRelation.metadata.alias_labels.includes('Alias'),
  );

  assert.ok(
    derived.placeholders.some(
      (placeholder) =>
        placeholder.uid === 'missing_b' &&
        placeholder.inferredRecordTypeKey === 'note_block',
    ),
  );
});

void test('deriveRoamGraphRelations reuses refs UID evidence for unresolved page title syntax', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_home',
        title: 'Home',
        'edit-time': 1700000000100,
        children: [
          {
            uid: 'block_1',
            string: 'Reference [[Missing Target]]',
            'edit-time': 1700000000101,
            refs: [{ uid: 'page_missing_uid' }],
            ':block/refs': [{ ':block/uid': 'page_missing_uid' }],
          },
        ],
      },
    ],
    'fixture.json',
  );
  const parsed = parseRoamGraph(pages, {});
  const derived = deriveRoamGraphRelations({
    pages: parsed.pages,
    blocks: parsed.blocks,
  });

  const pageReferenceRelation = derived.relations.find(
    (relation) =>
      relation.fromUid === 'block_1' &&
      relation.relationType === 'ref_page' &&
      relation.toUid === 'page_missing_uid',
  );

  assert.ok(pageReferenceRelation);
  assert.equal(
    derived.relations.some((relation) => relation.toUid.startsWith('unresolved_page_title:')),
    false,
  );
  assert.ok(
    derived.placeholders.some(
      (placeholder) =>
        placeholder.uid === 'page_missing_uid' &&
        placeholder.inferredRecordTypeKey === 'note_page',
    ),
  );
  assert.ok(
    derived.warnings.some(
      (warning) =>
        warning.code === 'unresolved_page_title_reference' &&
        warning.context?.resolvedUid === 'page_missing_uid',
    ),
  );
});

void test('deriveRoamGraphRelations does not consume known page refs for unresolved title fallback', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'known_uid',
        title: 'Known',
        'edit-time': 1700000000150,
      },
      {
        uid: 'page_home',
        title: 'Home',
        'edit-time': 1700000000200,
        children: [
          {
            uid: 'block_1',
            string: '[[Missing]] [[Known]]',
            'edit-time': 1700000000201,
            refs: [{ uid: 'known_uid' }, { uid: 'missing_uid' }],
            ':block/refs': [{ ':block/uid': 'known_uid' }, { ':block/uid': 'missing_uid' }],
          },
        ],
      },
    ],
    'fixture.json',
  );
  const parsed = parseRoamGraph(pages, {});
  const derived = deriveRoamGraphRelations({
    pages: parsed.pages,
    blocks: parsed.blocks,
  });

  assert.ok(
    derived.relations.some(
      (relation) =>
        relation.fromUid === 'block_1' &&
        relation.relationType === 'ref_page' &&
        relation.toUid === 'known_uid',
    ),
  );
  assert.ok(
    derived.relations.some(
      (relation) =>
        relation.fromUid === 'block_1' &&
        relation.relationType === 'ref_page' &&
        relation.toUid === 'missing_uid',
    ),
  );
  assert.equal(
    derived.placeholders.some((placeholder) => placeholder.uid === 'known_uid'),
    false,
  );
  assert.ok(
    derived.placeholders.some(
      (placeholder) =>
        placeholder.uid === 'missing_uid' &&
        placeholder.inferredRecordTypeKey === 'note_page',
    ),
  );
});

void test('deriveRoamGraphRelations keeps embed relation type for refs-backed embed targets', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_home',
        title: 'Home',
        'edit-time': 1700000000300,
        children: [
          {
            uid: 'block_1',
            string: '{{embed: ((block_2))}}',
            'edit-time': 1700000000301,
            refs: [{ uid: 'block_2' }],
            ':block/refs': [{ ':block/uid': 'block_2' }],
            children: [
              {
                uid: 'block_2',
                string: 'Embedded block',
                'edit-time': 1700000000302,
              },
            ],
          },
        ],
      },
    ],
    'fixture.json',
  );
  const parsed = parseRoamGraph(pages, {});
  const derived = deriveRoamGraphRelations({
    pages: parsed.pages,
    blocks: parsed.blocks,
  });

  assert.ok(
    derived.relations.some(
      (relation) =>
        relation.fromUid === 'block_1' &&
        relation.toUid === 'block_2' &&
        relation.relationType === 'embed_block',
    ),
  );
  assert.equal(
    derived.relations.some(
      (relation) =>
        relation.fromUid === 'block_1' &&
        relation.toUid === 'block_2' &&
        relation.relationType === 'ref_block',
    ),
    false,
  );
});

void test('deriveRoamGraphRelations does not map unresolved page title to unrelated known page UID', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'known_uid',
        title: 'Known',
        'edit-time': 1700000000350,
      },
      {
        uid: 'page_home',
        title: 'Home',
        'edit-time': 1700000000400,
        children: [
          {
            uid: 'block_1',
            string: '[[Missing]]',
            'edit-time': 1700000000401,
            refs: [{ uid: 'known_uid' }, { uid: 'missing_uid' }],
            ':block/refs': [{ ':block/uid': 'known_uid' }, { ':block/uid': 'missing_uid' }],
          },
        ],
      },
    ],
    'fixture.json',
  );
  const parsed = parseRoamGraph(pages, {});
  const derived = deriveRoamGraphRelations({
    pages: parsed.pages,
    blocks: parsed.blocks,
  });

  assert.ok(
    derived.relations.some(
      (relation) =>
        relation.fromUid === 'block_1' &&
        relation.relationType === 'ref_page' &&
        relation.toUid === 'missing_uid',
    ),
  );
  assert.equal(
    derived.relations.some(
      (relation) =>
        relation.fromUid === 'block_1' &&
        relation.relationType === 'ref_block' &&
        relation.toUid === 'missing_uid',
    ),
    false,
  );
  assert.ok(
    derived.placeholders.some(
      (placeholder) =>
        placeholder.uid === 'missing_uid' &&
        placeholder.inferredRecordTypeKey === 'note_page',
    ),
  );
  assert.ok(
    derived.warnings.some(
      (warning) =>
        warning.code === 'unresolved_page_title_reference' &&
        warning.context?.resolvedUid === 'missing_uid',
    ),
  );
});

void test('deriveRoamGraphRelations defaults ambiguous unresolved refs-array UIDs to page relations', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_home',
        title: 'Home',
        'edit-time': 1700000000450,
        children: [
          {
            uid: 'block_1',
            string: '[[Missing A]] [[Missing B]]',
            'edit-time': 1700000000451,
            refs: [{ uid: 'missing_uid_a' }, { uid: 'missing_uid_b' }],
            ':block/refs': [
              { ':block/uid': 'missing_uid_a' },
              { ':block/uid': 'missing_uid_b' },
            ],
          },
        ],
      },
    ],
    'fixture.json',
  );
  const parsed = parseRoamGraph(pages, {});
  const derived = deriveRoamGraphRelations({
    pages: parsed.pages,
    blocks: parsed.blocks,
  });

  assert.ok(
    derived.relations.some(
      (relation) =>
        relation.fromUid === 'block_1' &&
        relation.relationType === 'ref_page' &&
        relation.toUid === 'missing_uid_a',
    ),
  );
  assert.ok(
    derived.relations.some(
      (relation) =>
        relation.fromUid === 'block_1' &&
        relation.relationType === 'ref_page' &&
        relation.toUid === 'missing_uid_b',
    ),
  );
  assert.equal(
    derived.relations.some(
      (relation) =>
        relation.fromUid === 'block_1' &&
        relation.relationType === 'ref_block' &&
        (relation.toUid === 'missing_uid_a' || relation.toUid === 'missing_uid_b'),
    ),
    false,
  );
  assert.ok(
    derived.placeholders.some(
      (placeholder) =>
        placeholder.uid === 'missing_uid_a' &&
        placeholder.inferredRecordTypeKey === 'note_page',
    ),
  );
  assert.ok(
    derived.placeholders.some(
      (placeholder) =>
        placeholder.uid === 'missing_uid_b' &&
        placeholder.inferredRecordTypeKey === 'note_page',
    ),
  );
});

void test('deriveRoamGraphRelations emits typed placeholders for mixed unresolved UID usage', () => {
  const pages = validateRoamExportShape(
    [
      {
        uid: 'page_home',
        title: 'Home',
        'edit-time': 1700000000400,
        children: [
          {
            uid: 'block_page_ref',
            string: '[[Missing Page]]',
            'edit-time': 1700000000401,
            refs: [{ uid: 'shared_missing_uid' }],
            ':block/refs': [{ ':block/uid': 'shared_missing_uid' }],
          },
          {
            uid: 'block_block_ref',
            string: '((shared_missing_uid))',
            'edit-time': 1700000000402,
            refs: [{ uid: 'shared_missing_uid' }],
            ':block/refs': [{ ':block/uid': 'shared_missing_uid' }],
          },
        ],
      },
    ],
    'fixture.json',
  );
  const parsed = parseRoamGraph(pages, {});
  const derived = deriveRoamGraphRelations({
    pages: parsed.pages,
    blocks: parsed.blocks,
  });

  assert.ok(
    derived.relations.some(
      (relation) =>
        relation.fromUid === 'block_page_ref' &&
        relation.relationType === 'ref_page' &&
        relation.toUid === 'shared_missing_uid',
    ),
  );
  assert.ok(
    derived.relations.some(
      (relation) =>
        relation.fromUid === 'block_block_ref' &&
        relation.relationType === 'ref_block' &&
        relation.toUid === 'shared_missing_uid',
    ),
  );

  const sharedPlaceholders = derived.placeholders
    .filter((placeholder) => placeholder.uid === 'shared_missing_uid')
    .map((placeholder) => placeholder.inferredRecordTypeKey)
    .sort();
  assert.deepEqual(sharedPlaceholders, ['note_block', 'note_page']);
});
