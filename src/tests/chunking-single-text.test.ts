import { strict as assert } from 'node:assert';
import test from 'node:test';

import { buildSingleTextWindowUnits } from '../ingestion/chunking/adapters/single-text';

void test('buildSingleTextWindowUnits applies staged paragraph/line/sentence splitting', () => {
  const units = buildSingleTextWindowUnits({
    sourceRecordVersionId: 'rv_block_1',
    unitKeyPrefix: 'block:block_1:canonical',
    text: 'Short.\n\nSecond paragraph line one is long.\nSecond paragraph line two is long.',
    maxUnitCharacters: 28,
    metadata: {
      view: 'block_canonical',
    },
  });

  assert.ok(units.length >= 3);
  assert.equal(
    units.some((unit) => unit.metadata?.unitization_stage === 'paragraph'),
    true,
  );
  assert.equal(
    units.some((unit) => unit.metadata?.unitization_stage !== 'paragraph'),
    true,
  );
  assert.equal(
    units.every((unit) => (unit.charEnd ?? 0) > (unit.charStart ?? 0)),
    true,
  );
});

void test('buildSingleTextWindowUnits uses sentence splitting before hard fallback', () => {
  const units = buildSingleTextWindowUnits({
    sourceRecordVersionId: 'rv_block_3',
    unitKeyPrefix: 'block:block_3:canonical',
    text: 'Sentence one is long enough. Sentence two is long enough. Sentence three is long enough.',
    maxUnitCharacters: 35,
  });

  assert.equal(
    units.some((unit) => unit.metadata?.unitization_stage === 'sentence'),
    true,
  );
  assert.equal(
    units.some((unit) => unit.metadata?.unitization_stage === 'hard'),
    false,
  );
});

void test('buildSingleTextWindowUnits falls back to hard splits for pathological long spans', () => {
  const units = buildSingleTextWindowUnits({
    sourceRecordVersionId: 'rv_block_2',
    unitKeyPrefix: 'block:block_2:canonical',
    text: 'x'.repeat(120),
    maxUnitCharacters: 30,
  });

  assert.equal(units.length, 4);
  assert.equal(
    units.every((unit) => unit.metadata?.unitization_stage === 'hard'),
    true,
  );
  assert.equal(
    units.every((unit) => unit.text.length <= 30),
    true,
  );
});

void test('buildSingleTextWindowUnits preserves sentence boundaries with non-space whitespace delimiters', () => {
  const text = 'A.\n\nB.\t\tC.';
  const units = buildSingleTextWindowUnits({
    sourceRecordVersionId: 'rv_block_4',
    unitKeyPrefix: 'block:block_4:canonical',
    text,
    maxUnitCharacters: 4,
  });

  assert.deepEqual(
    units.map((unit) => unit.text),
    ['A.', 'B.', 'C.'],
  );
  assert.equal(
    units.every(
      (unit) =>
        unit.text === text.slice(unit.charStart ?? 0, unit.charEnd ?? 0),
    ),
    true,
  );
});
