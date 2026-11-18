import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  compileExomemFilterSql,
  normalizeLegacySearchFilters,
} from '../query/filter-compiler';

const aliases = {
  recordAlias: 'r',
  versionAlias: 'rv',
  sourceAlias: 's',
  collectionAlias: 'c',
} as const;

void test('exomem filter compiler uses explicit people semantics without collection_members shortcut', () => {
  const compiled = compileExomemFilterSql({
    filter: {
      people: {
        personIds: ['22222222-2222-4222-8222-222222222222'],
        includeAuthor: true,
        includeParticipants: true,
      },
    },
    aliases,
  });
  const sql = compiled.whereConditions.join('\n');

  assert.match(sql, /record_participants/u);
  assert.doesNotMatch(sql, /collection_members/u);
});

void test('exomem filter compiler applies active person and identity checks for people id predicates', () => {
  const compiled = compileExomemFilterSql({
    filter: {
      people: {
        personIds: ['22222222-2222-4222-8222-222222222222'],
        identityIds: ['33333333-3333-4333-8333-333333333333'],
        includeAuthor: true,
        includeParticipants: true,
      },
    },
    aliases,
  });
  const sql = compiled.whereConditions.join('\n');

  assert.match(sql, /FROM active_people p/u);
  assert.match(sql, /FROM active_person_identities pi/u);
});

void test('exomem filter compiler applies active identity-source checks for people name predicates', () => {
  const compiled = compileExomemFilterSql({
    filter: {
      people: {
        nameQuery: 'alice',
        includeAuthor: true,
        includeParticipants: true,
      },
    },
    aliases,
  });
  const sql = compiled.whereConditions.join('\n');

  assert.match(sql, /FROM active_person_identities pi/u);
  assert.match(sql, /LEFT JOIN active_person_identities pi ON pi\.id = rp\.person_identity_id/u);
});

void test('exomem filter compiler enforces rolesAnyOf without requiring person ids or name query', () => {
  const compiled = compileExomemFilterSql({
    filter: {
      people: {
        rolesAnyOf: ['participant'],
        includeAuthor: false,
        includeParticipants: true,
      },
    },
    aliases,
  });
  const sql = compiled.whereConditions.join('\n');

  assert.match(sql, /FROM record_participants rp/u);
  assert.match(sql, /rp\.role_key = ANY\(\$\d+::text\[\]\)/u);
  assert.match(sql, /JOIN active_people p ON p\.id = rp\.person_id/u);
  assert.match(sql, /\(rp\.person_identity_id IS NULL OR pi\.id IS NOT NULL\)/u);
  assert.deepEqual(compiled.params[0], ['participant']);
});

void test('exomem filter compiler compiles relation existence and metadata predicates', () => {
  const compiled = compileExomemFilterSql({
    filter: {
      hasOutgoingRelations: {
        relationTypeKeys: ['ref_block'],
        toRecordId: '33333333-3333-4333-8333-333333333333',
      },
      metadata: [
        {
          path: 'record.window_group_key',
          op: 'exists',
        },
      ],
    },
    aliases,
  });
  const sql = compiled.whereConditions.join('\n');

  assert.match(sql, /record_relations/u);
  assert.equal(
    compiled.params.some(
      (value) =>
        Array.isArray(value) &&
        value.length === 1 &&
        value[0] === 'window_group_key',
    ),
    true,
  );
  assert.ok(compiled.params.length >= 2);
});

void test('exomem filter compiler relation predicates require active relation endpoints', () => {
  const compiled = compileExomemFilterSql({
    filter: {
      hasOutgoingRelations: {
        relationTypeKeys: ['ref_block'],
      },
      hasIncomingRelations: {
        relationTypeKeys: ['reply_to'],
      },
    },
    aliases,
  });
  const sql = compiled.whereConditions.join('\n');

  assert.match(sql, /JOIN active_records related_record ON related_record\.id = rr\.to_record_id/u);
  assert.match(sql, /JOIN active_records related_record ON related_record\.id = rr\.from_record_id/u);
});

void test('exomem filter compiler enforces relation existence for empty relation filter objects', () => {
  const compiled = compileExomemFilterSql({
    filter: {
      hasOutgoingRelations: {},
      hasIncomingRelations: {},
    },
    aliases,
  });
  const sql = compiled.whereConditions.join('\n');

  assert.equal(compiled.whereConditions.length, 2);
  assert.match(sql, /rr\.from_record_id = r\.id/u);
  assert.match(sql, /rr\.to_record_id = r\.id/u);
  assert.match(sql, /JOIN active_records related_record/u);
});

void test('exomem filter compiler rejects unimplemented location.near', () => {
  assert.throws(
    () =>
      compileExomemFilterSql({
        filter: {
          location: {
            near: {
              lat: 1,
              lon: 2,
              radiusMeters: 300,
            },
          },
        },
        aliases,
      }),
    /location\.near is not implemented/u,
  );
});

void test('exomem filter compiler keeps capturedAt range predicates scoped inside record_locations EXISTS', () => {
  const compiled = compileExomemFilterSql({
    filter: {
      location: {
        capturedAt: {
          gte: '2025-01-01T00:00:00.000Z',
          lte: '2025-01-31T23:59:59.000Z',
        },
      },
    },
    aliases,
  });
  const sql = compiled.whereConditions.join('\n');

  assert.match(sql, /EXISTS\s+\(SELECT 1 FROM record_locations rl/u);
  assert.match(sql, /rl\.captured_at >= \$\d+::timestamptz/u);
  assert.match(sql, /rl\.captured_at <= \$\d+::timestamptz/u);
  assert.doesNotMatch(sql, /^\s*rl\.captured_at/mu);
});

void test('legacy filter normalization trims path prefixes before appending wildcard', () => {
  const normalized = normalizeLegacySearchFilters({
    collectionExternalPathPrefixes: ['  inbox/thread  ', '   '],
  });

  assert.deepEqual(normalized?.collectionExternalPathPrefixes, ['inbox/thread%']);
});

void test('exomem filter compiler rejects unsupported source metadata predicates', () => {
  assert.throws(
    () =>
      compileExomemFilterSql({
        filter: {
          metadata: [
            {
              path: 'source.foo',
              op: 'exists',
            },
          ],
        },
        aliases,
      }),
    /prefix "source" is not supported/u,
  );
});
