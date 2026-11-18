import { strict as assert } from 'node:assert';
import test from 'node:test';

import { buildExternalIdCandidates, parseNoteBlockAddress } from '../query/refs';

void test('externalId candidates keep exact-first order and add .md-stripped form', () => {
  assert.deepEqual(buildExternalIdCandidates('Folder/Note'), ['Folder/Note']);
  assert.deepEqual(buildExternalIdCandidates('Folder/Note.md'), [
    'Folder/Note.md',
    'Folder/Note',
  ]);
  assert.deepEqual(buildExternalIdCandidates('Folder/Note.MD'), [
    'Folder/Note.MD',
    'Folder/Note',
  ]);
});

void test('externalId candidates cover NFC and NFD normalization forms', () => {
  const nfc = 'Café/2026-05-27';
  const nfd = nfc.normalize('NFD');
  const candidates = buildExternalIdCandidates(nfc);

  assert.notEqual(nfc, nfd);
  assert.ok(candidates.includes(nfc));
  assert.ok(candidates.includes(nfd));
  assert.equal(candidates[0], nfc);

  const fromNfd = buildExternalIdCandidates(`${nfd}.md`);

  assert.ok(fromNfd.includes(nfc));
  assert.ok(fromNfd.includes(nfd));
});

void test('block addresses parse with and without .md and reject non-addresses', () => {
  assert.deepEqual(parseNoteBlockAddress('Folder/Note#^abc123'), {
    pagePathWithMd: 'Folder/Note.md',
    anchorId: 'abc123',
  });
  assert.deepEqual(parseNoteBlockAddress('Folder/Note.md#^abc-123_X'), {
    pagePathWithMd: 'Folder/Note.md',
    anchorId: 'abc-123_X',
  });
  assert.equal(parseNoteBlockAddress('Folder/Note'), undefined);
  assert.equal(parseNoteBlockAddress('#^abc'), undefined);
  assert.equal(parseNoteBlockAddress('Note#not-an-anchor'), undefined);
});
