import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const requireFromHere = createRequire(__filename);

const { buildWorkspaceEnvironment } = requireFromHere('../../scripts/lib/bootstrap.cjs') as {
  readonly buildWorkspaceEnvironment: (input: {
    readonly repoRoot: string;
    readonly baseEnvironment: NodeJS.ProcessEnv;
  }) => NodeJS.ProcessEnv;
};

void test('buildWorkspaceEnvironment reads EXOMEM_ENV_FILE instead of .env and rejects a missing file', () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'exomem-bootstrap-'));

  try {
    writeFileSync(join(repoRoot, '.env'), 'DATABASE_URL=postgresql://workspace/exomem\n');
    writeFileSync(join(repoRoot, '.env.demo'), 'DATABASE_URL=postgresql://workspace/exomem_demo\n');

    const environment = buildWorkspaceEnvironment({
      repoRoot,
      baseEnvironment: { EXOMEM_ENV_FILE: '.env.demo' },
    });

    assert.equal(environment.DATABASE_URL, 'postgresql://workspace/exomem_demo');
    assert.throws(
      () =>
        buildWorkspaceEnvironment({
          repoRoot,
          baseEnvironment: { EXOMEM_ENV_FILE: '.env.typo' },
        }),
      /EXOMEM_ENV_FILE=\.env\.typo does not exist/u,
    );
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

void test('buildWorkspaceEnvironment prefers workspace env over inherited shell values', () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'exomem-bootstrap-'));

  try {
    writeFileSync(join(repoRoot, '.env'), [
      'DATABASE_URL=postgresql://workspace/exomem',
      'EXOMEM_SETUP_MODE=host-dev',
      '',
    ].join('\n'));

    const environment = buildWorkspaceEnvironment({
      repoRoot,
      baseEnvironment: {
        DATABASE_URL: 'postgresql://shell/override',
        EXOMEM_SETUP_MODE: 'compose-local',
        PATH: '/usr/bin',
        KEEP_ME: 'yes',
      },
    });

    assert.equal(environment.DATABASE_URL, 'postgresql://workspace/exomem');
    assert.equal(environment.EXOMEM_SETUP_MODE, 'host-dev');
    assert.equal(environment.KEEP_ME, 'yes');
    assert.match(environment.PATH ?? '', /\/usr\/bin/u);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

void test('buildWorkspaceEnvironment preserves explicitly requested override keys', () => {
  const repoRoot = mkdtempSync(join(tmpdir(), 'exomem-bootstrap-'));

  try {
    writeFileSync(join(repoRoot, '.env'), [
      'DATABASE_URL=postgresql://workspace/exomem',
      'SHADOW_DATABASE_URL=postgresql://workspace/exomem_shadow',
      '',
    ].join('\n'));

    const environment = buildWorkspaceEnvironment({
      repoRoot,
      baseEnvironment: {
        DATABASE_URL: 'postgresql://override/exomem_smoke',
        SHADOW_DATABASE_URL: 'postgresql://override/exomem_smoke_shadow',
        EXOMEM_DX_PRESERVE_ENV_KEYS: 'DATABASE_URL, SHADOW_DATABASE_URL',
      },
    });

    assert.equal(environment.DATABASE_URL, 'postgresql://override/exomem_smoke');
    assert.equal(environment.SHADOW_DATABASE_URL, 'postgresql://override/exomem_smoke_shadow');
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});
