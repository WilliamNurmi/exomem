import { strict as assert } from 'node:assert';
import test from 'node:test';

import { getPublicParameterRegistry } from '../config/parameter-registry';
import { MESSENGER_DERIVATION } from '../ingestion/facebook-messenger/ingester';
import { OBSIDIAN_DERIVATION } from '../ingestion/obsidian/ingester';
import { RECORDINGS_DERIVATION } from '../ingestion/recordings/ingester';
import { ROAM_DERIVATION } from '../ingestion/roam/ingester';
import { TWITTER_DERIVATION } from '../ingestion/twitter/ingester';
import { VECTORIZATION_VERSION } from '../ingestion/vectorization';
import { createIngestParameterReader } from '../scripts/ingest-parameters';

void test('production ingesters retain their stored signature versions', () => {
  assert.equal(MESSENGER_DERIVATION.chunking.chunkingVersion, 'messenger_chunking_v6');
  assert.equal(OBSIDIAN_DERIVATION.parserVersion, 'obsidian_parser_v4');
  assert.equal(OBSIDIAN_DERIVATION.rendererVersion, 'obsidian_renderer_v5');
  assert.equal(OBSIDIAN_DERIVATION.chunking.chunkingVersion, 'obsidian_chunking_v2');
  assert.equal(ROAM_DERIVATION.parserVersion, 'roam_parser_v1');
  assert.equal(ROAM_DERIVATION.rendererVersion, 'roam_renderer_v1');
  assert.equal(ROAM_DERIVATION.chunking.chunkingVersion, 'roam_chunking_v1');
  assert.equal(RECORDINGS_DERIVATION.normalizationVersion, 'recordings_render_v2');
  assert.equal(RECORDINGS_DERIVATION.chunking.chunkingVersion, 'recordings_chunking_v1');
  assert.equal(TWITTER_DERIVATION.parserVersion, 'twitter_parser_v1');
  assert.equal(TWITTER_DERIVATION.chunking.documentChunkingVersion, 'twitter_document_chunking_v1');
  assert.equal(TWITTER_DERIVATION.chunking.transcriptChunkingVersion, 'twitter_dm_chunking_v1');
  assert.equal(VECTORIZATION_VERSION, 'embedding_pipeline_v1');
});

void test('the public vault folder exclusion list is empty and can be set per machine', () => {
  const definition = getPublicParameterRegistry().targets.obsidian_ingest?.parameters
    .find((parameter) => parameter.key === 'llmOwnedPathPrefixes');
  assert.equal(definition?.default, '');
  assert.deepEqual(definition.envVars, ['OBSIDIAN_LLM_OWNED_PATH_PREFIXES']);
});

void test('a retired flag fails before ingesting with a different identity scheme', () => {
  assert.throws(
    () => createIngestParameterReader('messenger_ingest', new Map([['message-identity-version', 'v1']])),
    /Unknown option --message-identity-version/,
  );
});
