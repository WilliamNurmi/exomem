import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

void test('embedding service Dockerfile preserves parameter registry path layout', () => {
  const dockerfile = readFileSync(
    resolve(process.cwd(), 'docker/embedding-service.Dockerfile'),
    'utf8',
  );

  assert.match(
    dockerfile,
    /^COPY config\/parameter-registry\.json \/workspace\/config\/parameter-registry\.json$/mu,
  );
  assert.match(
    dockerfile,
    /^WORKDIR \/workspace\/src\/scripts\/python\/embedding-service$/mu,
  );
  assert.match(
    dockerfile,
    /^COPY src\/scripts\/python\/embedding-service\/app \/workspace\/src\/scripts\/python\/embedding-service\/app$/mu,
  );
});
