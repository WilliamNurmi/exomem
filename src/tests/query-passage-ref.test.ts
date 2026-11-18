import { strict as assert } from 'node:assert';
import test from 'node:test';

import { decodePassageRef, encodePassageRef } from '../query/passage-ref';

const RECORD_ID = '11111111-1111-4111-8111-111111111111';
const RECORD_VERSION_ID = '22222222-2222-4222-8222-222222222222';

void test('decodePassageRef rejects null anchor payloads with validation error', () => {
  const raw = JSON.stringify({
    v: 1,
    r: RECORD_ID,
    rv: RECORD_VERSION_ID,
    a: null,
  });
  const passageRef = `passage_ref_v1_${Buffer.from(raw, 'utf8').toString('base64url')}`;

  assert.throws(
    () => decodePassageRef(passageRef),
    /anchor is missing/u,
  );
});

void test('decodePassageRef round-trips encoded payload', () => {
  const passageRef = encodePassageRef({
    recordId: RECORD_ID,
    recordVersionId: RECORD_VERSION_ID,
    anchor: {
      textChunkId: '33333333-3333-4333-8333-333333333333',
      chunkIndex: 12,
      anchorRank: 4,
    },
  });
  const decoded = decodePassageRef(passageRef);

  assert.equal(decoded.recordId, RECORD_ID);
  assert.equal(decoded.recordVersionId, RECORD_VERSION_ID);
  assert.equal(decoded.anchor.chunkIndex, 12);
  assert.equal(decoded.anchor.anchorRank, 4);
  assert.equal(decoded.anchor.textChunkId, '33333333-3333-4333-8333-333333333333');
});
