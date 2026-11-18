import { strict as assert } from 'node:assert';
import test from 'node:test';

import { normalizeRoamRenderedText } from '../ingestion/roam/rendering-text';

void test('normalizeRoamRenderedText removes Roam emphasis markup but keeps strikethrough', () => {
  const value =
    '^^**Reviewing the prototype**^^ __today__ ~~still testing~~';
  const normalized = normalizeRoamRenderedText(value);

  assert.equal(
    normalized,
    'Reviewing the prototype today ~~still testing~~',
  );
});
