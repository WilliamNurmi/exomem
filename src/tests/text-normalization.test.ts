import { strict as assert } from 'node:assert';
import test from 'node:test';

import { normalizeText } from '../ingestion/shared/text-normalization';

void test('normalizeText repairs common mojibake sequences', () => {
  const result = normalizeText('Example NÃ¤me');

  assert.equal(result.normalizedText, 'Example Näme');
  assert.ok(result.normalizationSteps.includes('repair_mojibake'));
});

void test('normalizeText trims and collapses whitespace', () => {
  const result = normalizeText('  hello\n\n  world   ');

  assert.equal(result.normalizedText, 'hello world');
  assert.ok(result.normalizationSteps.includes('trim'));
  assert.ok(result.normalizationSteps.includes('collapse_whitespace'));
});
