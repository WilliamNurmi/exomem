import { PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  buildRoamDesiredChunkRows,
  buildRoamRecordDrafts,
  buildRoamRelationDrafts,
  excludeExistingPlaceholderDrafts,
  RoamRecordDraft,
} from '../ingestion/roam/persistence';
import { createRoamChunkLayers, ROAM_BLOCK_CANONICAL_LAYER_KEY } from '../ingestion/roam/layers';
import { ParsedRoamBlock, ParsedRoamPage } from '../ingestion/roam/types';

const buildPage = (input: {
  readonly uid: string;
  readonly title: string;
  readonly editTimeMs?: number;
}): ParsedRoamPage => ({
  uid: input.uid,
  titleRaw: input.title,
  titleNormalized: input.title,
  normalizationSteps: [],
  occurredAt: new Date(input.editTimeMs ?? 1_700_000_000_000),
  editTimeMs: input.editTimeMs ?? 1_700_000_000_000,
  createTimeMs: 1_600_000_000_000,
  topLevelBlockUids: [],
  rawMetadata: {},
});

const buildBlock = (input: {
  readonly uid: string;
  readonly pageUid: string;
  readonly text: string;
  readonly editTimeMs?: number;
}): ParsedRoamBlock => ({
  uid: input.uid,
  pageUid: input.pageUid,
  parentUid: input.pageUid,
  parentType: 'page',
  siblingIndex: 0,
  outlineIndex: 0,
  childBlockUids: [],
  textRaw: input.text,
  textNormalized: input.text,
  normalizationSteps: [],
  isReferenceOnlyText: false,
  occurredAt: new Date(input.editTimeMs ?? 1_700_000_000_000),
  editTimeMs: input.editTimeMs ?? 1_700_000_000_000,
  createTimeMs: 1_600_000_000_000,
  refsUids: [],
  syntaxOccurrences: [],
  rawMetadata: {},
});

const draftFixtureInput = (input: {
  readonly rendererVersion?: string;
  readonly pageEditTimeMs?: number;
}) => ({
  pages: [buildPage({ uid: 'page_a', title: 'Page A', editTimeMs: input.pageEditTimeMs })],
  blocks: [buildBlock({ uid: 'block_1', pageUid: 'page_a', text: 'Block text' })],
  placeholders: [
    {
      uid: 'missing_page',
      inferredRecordTypeKey: 'note_page' as const,
      reason: 'unresolved_reference',
    },
  ],
  parserVersion: 'roam_parser_v1',
  rendererVersion: input.rendererVersion ?? 'roam_renderer_v1',
});

void test('Roam record drafts change signatures when renderer or edit time changes', () => {
  const baseline = buildRoamRecordDrafts(draftFixtureInput({}));
  const rendererBumped = buildRoamRecordDrafts(
    draftFixtureInput({ rendererVersion: 'roam_renderer_v2' })
  );
  const editTimeBumped = buildRoamRecordDrafts(
    draftFixtureInput({ pageEditTimeMs: 1_700_000_999_000 })
  );
  const byId = (drafts: readonly RoamRecordDraft[], externalId: string): RoamRecordDraft => {
    const draft = drafts.find((candidate) => candidate.externalId === externalId);

    assert.notEqual(draft, undefined);

    return draft as RoamRecordDraft;
  };

  assert.notEqual(
    byId(baseline, 'page_a').contentSignature,
    byId(rendererBumped, 'page_a').contentSignature
  );
  assert.notEqual(
    byId(baseline, 'page_a').contentSignature,
    byId(editTimeBumped, 'page_a').contentSignature
  );
  assert.equal(
    byId(baseline, 'block_1').contentSignature,
    byId(editTimeBumped, 'block_1').contentSignature
  );
});

void test('Roam placeholder drafts carry pending metadata and inferred titles', () => {
  const drafts = buildRoamRecordDrafts(draftFixtureInput({}));
  const placeholder = drafts.find((draft) => draft.isPlaceholder);

  if (placeholder === undefined) {
    throw new Error('Expected a placeholder draft in the fixture output.');
  }

  assert.equal(placeholder.recordTypeKey, 'note_page');
  assert.equal(placeholder.version.title, 'Unresolved page missing_page');
  assert.equal(placeholder.version.bodyText, null);
  assert.deepEqual(placeholder.metadata, {
    pending: true,
    unresolved: true,
    reason: 'unresolved_reference',
  });
});

void test('excludeExistingPlaceholderDrafts drops placeholders whose real record exists', async () => {
  const drafts = buildRoamRecordDrafts(draftFixtureInput({}));
  const prismaStub = {
    record: {
      findMany: () =>
        Promise.resolve([
          {
            recordTypeKey: 'note_page',
            externalId: 'missing_page',
            metadata: { source_kind: 'roam_page' },
          },
        ]),
    },
  } as unknown as PrismaClient;

  const filtered = await excludeExistingPlaceholderDrafts(prismaStub, {
    sourceId: 'source-1',
    drafts,
  });

  assert.equal(filtered.length, drafts.length - 1);
  assert.equal(
    filtered.some((draft) => draft.isPlaceholder),
    false
  );
});

void test('excludeExistingPlaceholderDrafts keeps placeholders whose stored record is itself a placeholder', async () => {
  const drafts = buildRoamRecordDrafts(draftFixtureInput({}));
  const prismaStub = {
    record: {
      findMany: () =>
        Promise.resolve([
          {
            recordTypeKey: 'note_page',
            externalId: 'missing_page',
            metadata: { pending: true, unresolved: true, reason: 'unresolved_reference' },
          },
        ]),
    },
  } as unknown as PrismaClient;

  const filtered = await excludeExistingPlaceholderDrafts(prismaStub, {
    sourceId: 'source-1',
    drafts,
  });

  assert.equal(filtered.length, drafts.length);
  assert.equal(
    filtered.some((draft) => draft.isPlaceholder),
    true
  );
});

void test('Roam relation drafts resolve duplicate uids by relation type', () => {
  const drafts = buildRoamRecordDrafts({
    pages: [buildPage({ uid: 'shared_uid', title: 'Shared' })],
    blocks: [
      buildBlock({ uid: 'shared_uid', pageUid: 'other_page', text: 'block twin' }),
      buildBlock({ uid: 'block_1', pageUid: 'shared_uid', text: 'referencing block' }),
    ],
    placeholders: [],
    parserVersion: 'roam_parser_v1',
    rendererVersion: 'roam_renderer_v1',
  });
  const relationDrafts = buildRoamRelationDrafts({
    relations: [
      {
        fromUid: 'block_1',
        toUid: 'shared_uid',
        relationType: 'ref_page',
        metadata: {},
      },
      {
        fromUid: 'block_1',
        toUid: 'shared_uid',
        relationType: 'ref_block',
        metadata: {},
      },
    ],
    drafts,
  });

  assert.deepEqual(
    relationDrafts.map(
      (draft) => `${draft.fromRecordTypeKey}:${draft.fromExternalId}->${draft.toRecordTypeKey}:${draft.toExternalId}`
    ),
    [
      'note_block:block_1->note_page:shared_uid',
      'note_block:block_1->note_block:shared_uid',
    ]
  );
});

void test('Roam outline_parent relation drafts resolve from-type by parent_type with draft fallback', () => {
  const drafts = buildRoamRecordDrafts({
    pages: [buildPage({ uid: 'page_a', title: 'Page A' })],
    blocks: [buildBlock({ uid: 'block_1', pageUid: 'page_a', text: 'child' })],
    placeholders: [],
    parserVersion: 'roam_parser_v1',
    rendererVersion: 'roam_renderer_v1',
  });
  const relationDrafts = buildRoamRelationDrafts({
    relations: [
      {
        fromUid: 'page_a',
        toUid: 'block_1',
        relationType: 'outline_parent',
        metadata: { parent_type: 'page' },
      },
      {
        fromUid: 'block_1',
        toUid: 'block_2',
        relationType: 'outline_parent',
        metadata: { parent_type: 'block' },
      },
      {
        fromUid: 'page_a',
        toUid: 'block_1',
        relationType: 'outline_parent',
        metadata: {},
      },
    ],
    drafts,
  });

  assert.deepEqual(
    relationDrafts.map((draft) => draft.fromRecordTypeKey),
    ['note_page', 'note_block', 'note_page']
  );
  assert.deepEqual(
    relationDrafts.map((draft) => draft.toRecordTypeKey),
    ['note_block', 'note_block', 'note_block']
  );
});

void test('buildRoamDesiredChunkRows maps active versions by uid onto owner-scoped rows', async () => {
  const pages = [buildPage({ uid: 'page_a', title: 'Page A' })];
  const blocks = [
    buildBlock({
      uid: 'block_1',
      pageUid: 'page_a',
      text: 'A block with enough text to form a canonical chunk unit.',
    }),
  ];
  const drafts = buildRoamRecordDrafts({
    pages,
    blocks,
    placeholders: [],
    parserVersion: 'roam_parser_v1',
    rendererVersion: 'roam_renderer_v1',
  });
  const rows = await buildRoamDesiredChunkRows({
    pages,
    blocks,
    renderedViews: {
      blockViews: [],
      pageSections: [],
      pageOutlines: [],
      warnings: [],
    },
    recordDrafts: drafts,
    activeVersionByIdentityKey: {
      'note_page::page_a': { versionId: 'rv_page_a' },
      'note_block::block_1': { versionId: 'rv_block_1' },
    },
    chunkingVersion: 'roam_chunking_v1',
    chunkLayers: createRoamChunkLayers(
      [ROAM_BLOCK_CANONICAL_LAYER_KEY],
      [
        {
          profileKey: 'window_48_16',
          targetTokenCount: 48,
          overlapTokenCount: 16,
          minimumTokenCount: 1,
        },
      ]
    ),
    tokenCounter: {
      key: 'heuristic_v1',
      countTokens: (text: string) => Math.max(1, Math.ceil(text.length / 4)),
    },
  });

  assert.equal(rows.length > 0, true);
  assert.equal(
    rows.every((row) => row.recordVersionId === 'rv_block_1'),
    true
  );
  assert.equal(
    rows.every((row) => row.chunkTypeKey === ROAM_BLOCK_CANONICAL_LAYER_KEY),
    true
  );
  assert.equal(
    rows.every((row) =>
      row.sources.every((source) => source.sourceRecordVersionId === 'rv_block_1')
    ),
    true
  );
});
