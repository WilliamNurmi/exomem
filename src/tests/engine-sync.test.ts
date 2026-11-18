import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  buildWindowedChunkRowsFromUnits,
  diffDesiredRelations,
  SyncRelationDraft,
  SyncStoredRelation,
} from '../ingestion/engine';

void test('windowed chunk rows preserve numeric unit ordering for chunk indices', async () => {
  const rows = await buildWindowedChunkRowsFromUnits({
    unitsByLayerKey: {
      page_rendered_section: [
        {
          ownerRecordVersionId: 'rv_page',
          unitKey: 'page:page_a:section:10',
          unitOrder: 10,
          text: 'Section 10',
          metadata: {
            view: 'page_rendered_section',
            section_index: 10,
          },
        },
        {
          ownerRecordVersionId: 'rv_page',
          unitKey: 'page:page_a:section:2',
          unitOrder: 2,
          text: 'Section 2',
          metadata: {
            view: 'page_rendered_section',
            section_index: 2,
          },
        },
      ],
    },
    chunkingVersion: 'engine_test_v1',
    chunkLayers: [
      {
        layerKey: 'page_rendered_section',
        mode: 'windowed',
        profiles: [
          {
            profileKey: 'window_200_100',
            targetTokenCount: 200,
            overlapTokenCount: 100,
            minimumTokenCount: 40,
          },
        ],
      },
    ],
    tokenCounter: {
      key: 'heuristic_v1',
      countTokens: () => 1,
    },
  });
  const sorted = rows.slice().sort((left, right) => left.chunkIndex - right.chunkIndex);

  assert.equal(rows.length, 2);
  assert.deepEqual(
    sorted.map((row) => row.text),
    ['Section 2', 'Section 10']
  );
});

void test('windowed chunk rows suppress equivalent short-view profile duplicates', async () => {
  const rows = await buildWindowedChunkRowsFromUnits({
    unitsByLayerKey: {
      block_canonical: [
        {
          ownerRecordVersionId: 'rv_block',
          windowGroupKey: 'block:block_1:canonical',
          windowGroupOrder: 0,
          unitKey: 'block:block_1:canonical:unit:0',
          unitOrder: 0,
          sourceRecordVersionId: 'rv_block',
          text: 'short block',
          metadata: {
            view: 'block_canonical',
          },
        },
      ],
    },
    chunkingVersion: 'engine_test_v1',
    chunkLayers: [
      {
        layerKey: 'block_canonical',
        mode: 'windowed',
        profiles: [
          {
            profileKey: 'window_200_100',
            targetTokenCount: 200,
            overlapTokenCount: 100,
            minimumTokenCount: 40,
          },
          {
            profileKey: 'window_400_200',
            targetTokenCount: 400,
            overlapTokenCount: 200,
            minimumTokenCount: 80,
          },
        ],
      },
    ],
    tokenCounter: {
      key: 'heuristic_v1',
      countTokens: () => 2,
    },
  });

  assert.deepEqual(
    rows.map((row) => row.profileKey),
    ['window_200_100']
  );
});

const relationDraft = (input: {
  readonly from: string;
  readonly to: string;
  readonly type?: string;
}): SyncRelationDraft => ({
  fromRecordTypeKey: 'note_block',
  fromExternalId: input.from,
  toRecordTypeKey: 'note_page',
  toExternalId: input.to,
  relationTypeKey: input.type ?? 'ref_page',
  metadata: {},
});

const storedRelation = (input: {
  readonly id: string;
  readonly fromRecordId: string;
  readonly toRecordId: string;
  readonly type?: string;
}): SyncStoredRelation => ({
  relationId: input.id,
  fromRecordId: input.fromRecordId,
  toRecordId: input.toRecordId,
  relationTypeKey: input.type ?? 'ref_page',
});

void test('relation diff resolves targets from the bundle and stored records', () => {
  const diff = diffDesiredRelations({
    relationDrafts: [
      relationDraft({ from: 'b1', to: 'p1' }),
      relationDraft({ from: 'b1', to: 'p_stored' }),
    ],
    recordIdByIdentityKey: {
      'note_block::b1': 'rec_b1',
      'note_page::p1': 'rec_p1',
    },
    storedRecordIdByIdentityKey: {
      'note_page::p_stored': 'rec_p_stored',
    },
    storedRelations: [],
    reconciliationPolicy: 'source-scope',
    unresolvedPolicy: 'throw',
  });

  assert.deepEqual(
    diff.desiredRows.map((row) => `${row.fromRecordId}->${row.toRecordId}`),
    ['rec_b1->rec_p1', 'rec_b1->rec_p_stored']
  );
  assert.equal(diff.staleRelationIds.length, 0);
});

void test('relation diff throws on unresolved drafts under the throw policy', () => {
  assert.throws(
    () =>
      diffDesiredRelations({
        relationDrafts: [relationDraft({ from: 'b1', to: 'missing' })],
        recordIdByIdentityKey: {
          'note_block::b1': 'rec_b1',
        },
        storedRecordIdByIdentityKey: {},
        storedRelations: [],
        reconciliationPolicy: 'source-scope',
        unresolvedPolicy: 'throw',
      }),
    /Unable to resolve 1 sync relation drafts/u
  );
});

void test('relation diff skips unresolved drafts under the skip policy', () => {
  const diff = diffDesiredRelations({
    relationDrafts: [
      relationDraft({ from: 'b1', to: 'p1' }),
      relationDraft({ from: 'b1', to: 'missing' }),
    ],
    recordIdByIdentityKey: {
      'note_block::b1': 'rec_b1',
      'note_page::p1': 'rec_p1',
    },
    storedRecordIdByIdentityKey: {},
    storedRelations: [],
    reconciliationPolicy: 'source-scope',
    unresolvedPolicy: 'skip',
  });

  assert.equal(diff.desiredRows.length, 1);
  assert.equal(diff.skippedUnresolvedCount, 1);
});

void test('source-scope reconciliation deletes stale relations from records outside the bundle', () => {
  const diff = diffDesiredRelations({
    relationDrafts: [relationDraft({ from: 'b1', to: 'p1' })],
    recordIdByIdentityKey: {
      'note_block::b1': 'rec_b1',
      'note_page::p1': 'rec_p1',
    },
    storedRecordIdByIdentityKey: {},
    storedRelations: [
      storedRelation({ id: 'rel_keep', fromRecordId: 'rec_b1', toRecordId: 'rec_p1' }),
      storedRelation({
        id: 'rel_from_deleted_record',
        fromRecordId: 'rec_gone',
        toRecordId: 'rec_p1',
      }),
    ],
    reconciliationPolicy: 'source-scope',
    unresolvedPolicy: 'throw',
  });

  assert.deepEqual(diff.staleRelationIds, ['rel_from_deleted_record']);
});

void test('bundle-from-scope reconciliation keeps relations from records missing from the bundle', () => {
  const diff = diffDesiredRelations({
    relationDrafts: [relationDraft({ from: 'b1', to: 'p1' })],
    recordIdByIdentityKey: {
      'note_block::b1': 'rec_b1',
      'note_page::p1': 'rec_p1',
    },
    storedRecordIdByIdentityKey: {},
    storedRelations: [
      storedRelation({
        id: 'rel_stale_in_bundle',
        fromRecordId: 'rec_b1',
        toRecordId: 'rec_other',
      }),
      storedRelation({
        id: 'rel_from_earlier_dump',
        fromRecordId: 'rec_gone',
        toRecordId: 'rec_p1',
      }),
    ],
    reconciliationPolicy: 'bundle-from-scope',
    unresolvedPolicy: 'throw',
  });

  assert.deepEqual(diff.staleRelationIds, ['rel_stale_in_bundle']);
});
