import { strict as assert } from 'node:assert';
import test from 'node:test';

import { formatAssetResourceUri, formatRecordResourceUri, parseAssetResourceUri, parseRecordResourceUri } from '../query/resource-uri';

const RECORD_ID = '11111111-1111-4111-8111-111111111111';
const ASSET_ID = '66666666-6666-4666-8666-666666666666';

void test('record resource URI format/parse round-trips defaults', () => {
  const uri = formatRecordResourceUri({
    recordId: RECORD_ID,
  });
  const parsed = parseRecordResourceUri(uri);

  assert.equal(parsed.recordId, RECORD_ID);
  assert.equal(parsed.view, 'agent');
  assert.equal(parsed.version, 'current');
});

void test('record resource URI format/parse round-trips explicit view and version', () => {
  const uri = formatRecordResourceUri({
    recordId: RECORD_ID,
    view: 'rendered',
    version: 3,
  });
  const parsed = parseRecordResourceUri(uri);

  assert.equal(parsed.recordId, RECORD_ID);
  assert.equal(parsed.view, 'rendered');
  assert.equal(parsed.version, 3);
});

void test('record resource URI parser rejects invalid protocol', () => {
  assert.throws(
    () => parseRecordResourceUri(`https://record/${RECORD_ID}?view=agent&version=current`),
    /Invalid record resource URI protocol/u,
  );
});


void test('asset resource URI defaults to the original variant and round-trips the thumbnail', () => {
  const original = formatAssetResourceUri({ assetId: ASSET_ID });

  assert.equal(original, `exomem://asset/${ASSET_ID}?variant=original`);
  assert.deepEqual(parseAssetResourceUri(original), { assetId: ASSET_ID, variant: 'original' });
  assert.deepEqual(parseAssetResourceUri(`exomem://asset/${ASSET_ID}`), { assetId: ASSET_ID, variant: 'original' });
  assert.deepEqual(parseAssetResourceUri(formatAssetResourceUri({ assetId: ASSET_ID, variant: 'thumbnail' })), {
    assetId: ASSET_ID,
    variant: 'thumbnail',
  });
});

void test('asset resource URI parser rejects other hosts, bad ids and unknown variants', () => {
  assert.throws(() => parseAssetResourceUri(`exomem://record/${ASSET_ID}`), /Invalid asset resource host/u);
  assert.throws(() => parseAssetResourceUri('exomem://asset/not-a-uuid'), /assetId must be a valid UUID/u);
  assert.throws(() => parseAssetResourceUri(`exomem://asset/${ASSET_ID}?variant=huge`), /Invalid asset resource variant/u);
});
