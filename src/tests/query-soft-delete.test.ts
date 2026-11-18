import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  ACTIVE_SQL_VIEW_NAMES,
  activeCollectionWhere,
  activePersonIdentityWhere,
  activeRecordWhere,
  activeRelationEndpointWhere,
  activeSourceWhere,
  buildActivePersonIdentitySqlPredicate,
  buildActiveRecordSqlPredicate,
  qualifyActiveView,
} from '../query/soft-delete';

void test('soft-delete helpers define canonical active Prisma scopes', () => {
  assert.deepEqual(activeSourceWhere(), {
    deletedAt: null,
  });
  assert.deepEqual(activePersonIdentityWhere(), {
    deletedAt: null,
    source: {
      is: {
        deletedAt: null,
      },
    },
  });
  assert.deepEqual(activeCollectionWhere(), {
    deletedAt: null,
    source: {
      is: {
        deletedAt: null,
      },
    },
  });
  assert.deepEqual(activeRecordWhere(), {
    deletedAt: null,
    source: {
      is: {
        deletedAt: null,
      },
    },
    OR: [
      {
        collectionId: null,
      },
      {
        collection: {
          is: {
            deletedAt: null,
            source: {
              is: {
                deletedAt: null,
              },
            },
          },
        },
      },
    ],
  });
  assert.deepEqual(activeRelationEndpointWhere(), activeRecordWhere());
});

void test('soft-delete helpers define canonical SQL predicates', () => {
  assert.equal(
    buildActivePersonIdentitySqlPredicate({
      identityAlias: 'pi',
      sourceAlias: 's',
    }),
    '(pi.deleted_at IS NULL AND s.deleted_at IS NULL)',
  );
  assert.equal(
    buildActiveRecordSqlPredicate({
      recordAlias: 'r',
      sourceAlias: 's',
      collectionAlias: 'c',
    }),
    '(r.deleted_at IS NULL AND s.deleted_at IS NULL AND (r.collection_id IS NULL OR c.id IS NOT NULL))',
  );
});

void test('soft-delete view names resolve with aliases', () => {
  assert.equal(
    qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.record, 'r'),
    'active_records r',
  );
  assert.equal(
    qualifyActiveView(ACTIVE_SQL_VIEW_NAMES.personIdentity, 'pi'),
    'active_person_identities pi',
  );
});
