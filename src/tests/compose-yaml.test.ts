import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

void test('compose-local cpu embeddings service enables rerank endpoint', () => {
  const composeFile = readFileSync(
    resolve(process.cwd(), 'compose.yaml'),
    'utf8',
  );

  assert.match(
    composeFile,
    /embeddings-cpu:[\s\S]*RERANK_ENDPOINT:\s+http:\/\/0\.0\.0\.0:8000\/v1\/rerank[\s\S]*RERANK_ENABLED:\s+"true"/mu,
  );
});
