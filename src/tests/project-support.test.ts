import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  buildDisposableDatabaseName,
  createComposeLocalSuperuserDatabaseUrl,
  resolveEmbeddingsHealthEndpoint,
  resolveSetupMode,
} from '../scripts/project-support';

void test('resolveSetupMode accepts the supported explicit setup modes', () => {
  assert.equal(resolveSetupMode({}), 'host-dev');
  assert.equal(resolveSetupMode({ EXOMEM_SETUP_MODE: 'compose-local' }), 'compose-local');
  assert.equal(resolveSetupMode({ EXOMEM_SETUP_MODE: 'host-dev' }), 'host-dev');
});

void test('buildDisposableDatabaseName trims long names while preserving the suffix', () => {
  const databaseName = buildDisposableDatabaseName(
    'exomem_primary_database_name_that_is_longer_than_postgres_allows',
    'smoke_1234567890ab',
  );

  assert.ok(databaseName.endsWith('_smoke_1234567890ab'));
  assert.ok(databaseName.length <= 63);
});

void test('createComposeLocalSuperuserDatabaseUrl rewrites credentials and postgres database', () => {
  assert.equal(
    createComposeLocalSuperuserDatabaseUrl('postgresql://exomem@127.0.0.1:55432/exomem'),
    'postgresql://postgres:postgres@127.0.0.1:55432/postgres',
  );
});

void test('resolveEmbeddingsHealthEndpoint only opts in when local embeddings were explicitly enabled', () => {
  assert.equal(resolveEmbeddingsHealthEndpoint({
    EXOMEM_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8010/v1/embeddings',
    EXTERNAL_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8010/v1/embeddings',
  }), undefined);

  assert.equal(resolveEmbeddingsHealthEndpoint({
    EXOMEM_STACK_EMBEDDINGS_CPU: 'true',
    EXOMEM_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8010/v1/embeddings',
  }), 'http://127.0.0.1:8010/healthz');

  assert.equal(resolveEmbeddingsHealthEndpoint({
    EXOMEM_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8010/v1/embeddings',
    EXTERNAL_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8011/v1/embeddings',
  }), 'http://127.0.0.1:8011/healthz');

  assert.equal(resolveEmbeddingsHealthEndpoint({
    EXOMEM_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8010/v1/embeddings',
    EXTERNAL_EMBEDDINGS_ENDPOINT: 'https://example.com/v1/embeddings',
  }), undefined);

  assert.equal(resolveEmbeddingsHealthEndpoint({
    EXOMEM_STACK_EMBEDDINGS_CPU: 'on',
    EXOMEM_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8010/v1/embeddings',
  }), 'http://127.0.0.1:8010/healthz');

  assert.equal(resolveEmbeddingsHealthEndpoint({
    EXOMEM_STACK_EMBEDDINGS_CPU: 'yes',
    EXOMEM_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8010/v1/embeddings',
  }), 'http://127.0.0.1:8010/healthz');

  assert.equal(resolveEmbeddingsHealthEndpoint({
    EXOMEM_STACK_EMBEDDINGS_CPU: '1',
    EXOMEM_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8010/v1/embeddings',
  }), 'http://127.0.0.1:8010/healthz');

  assert.equal(resolveEmbeddingsHealthEndpoint({
    EXOMEM_EMBEDDINGS_ENDPOINT: 'http://localhost:9000/v1/embeddings',
    EXTERNAL_EMBEDDINGS_ENDPOINT: 'http://localhost:9000/v1/embeddings',
  }), 'http://localhost:9000/healthz');

  assert.equal(resolveEmbeddingsHealthEndpoint({
    EXOMEM_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:9100/v1/embeddings',
    EXTERNAL_EMBEDDINGS_ENDPOINT: '',
  }), 'http://127.0.0.1:9100/healthz');

  assert.equal(resolveEmbeddingsHealthEndpoint({
    EXOMEM_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8123/v1/embeddings',
    EXTERNAL_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8000/v1/embeddings',
  }), undefined);

  assert.equal(resolveEmbeddingsHealthEndpoint({
    EXOMEM_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8000/v1/embeddings',
    EXTERNAL_EMBEDDINGS_ENDPOINT: '',
  }), undefined);
});
