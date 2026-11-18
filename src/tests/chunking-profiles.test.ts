import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createMessengerChunkLayers } from '../ingestion/chunking';

void test('createMessengerChunkLayers uses provided profile definitions', () => {
  const layers = createMessengerChunkLayers([
    {
      profileKey: 'window_150_30',
      targetTokenCount: 150,
      overlapTokenCount: 30,
      minimumTokenCount: 30,
    },
  ]);

  assert.equal(layers.length, 1);
  if (layers[0].mode !== 'windowed') {
    throw new Error('Expected createMessengerChunkLayers to return a windowed layer.');
  }
  assert.deepEqual(
    layers[0].profiles,
    [
      {
        profileKey: 'window_150_30',
        targetTokenCount: 150,
        overlapTokenCount: 30,
        minimumTokenCount: 30,
      },
    ],
  );
});
