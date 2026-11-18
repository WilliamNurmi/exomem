import { strict as assert } from 'node:assert';
import { createRequire } from 'node:module';
import test from 'node:test';

const requireFromHere = createRequire(__filename);

const {
  assertSetupModeSupportedInWorktree,
  buildEnvScaffold,
  findComposeLocalScaffoldMismatches,
} = requireFromHere('../../scripts/project-setup.cjs') as {
  readonly assertSetupModeSupportedInWorktree: (input: {
    readonly mode: 'compose-local' | 'host-dev';
    readonly isPrimaryWorktree: boolean;
    readonly hasEnvFile: boolean;
  }) => void;
  readonly buildEnvScaffold: (input: {
    readonly repoRoot: string;
    readonly mode: 'compose-local' | 'host-dev';
  }) => string;
  readonly findComposeLocalScaffoldMismatches: (
    existingEnv: Readonly<Record<string, string>>,
    composeOverlay: Readonly<Record<string, string>>,
  ) => readonly string[];
};

void test('secondary worktrees are set up only in host-dev mode and from their own .env', () => {
  assert.throws(
    () => {
      assertSetupModeSupportedInWorktree({ mode: 'compose-local', isPrimaryWorktree: false, hasEnvFile: true });
    },
    /Compose-local setup is only supported from the primary git worktree/u,
  );
  assert.throws(
    () => {
      assertSetupModeSupportedInWorktree({ mode: 'host-dev', isPrimaryWorktree: false, hasEnvFile: false });
    },
    /secondary git worktree has no \.env yet/u,
  );
  assert.doesNotThrow(() => {
    assertSetupModeSupportedInWorktree({ mode: 'host-dev', isPrimaryWorktree: false, hasEnvFile: true });
  });
  assert.doesNotThrow(() => {
    assertSetupModeSupportedInWorktree({ mode: 'compose-local', isPrimaryWorktree: true, hasEnvFile: false });
  });
});

void test('compose-local scaffold validation ignores custom external embeddings and rerank endpoints', () => {
  const composeOverlay = {
    EXOMEM_SETUP_MODE: 'compose-local',
    DATABASE_URL: 'postgresql://exomem@127.0.0.1:55432/exomem',
    SHADOW_DATABASE_URL: 'postgresql://exomem@127.0.0.1:55432/exomem_shadow',
    EXOMEM_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8010/v1/embeddings',
    EXTERNAL_EMBEDDINGS_ENDPOINT: 'http://127.0.0.1:8010/v1/embeddings',
    RERANK_ENDPOINT: 'http://127.0.0.1:8010/v1/rerank',
  } as const;

  assert.deepEqual(
    findComposeLocalScaffoldMismatches({
      ...composeOverlay,
      EXTERNAL_EMBEDDINGS_ENDPOINT: 'https://example.com/v1/embeddings',
      RERANK_ENDPOINT: 'https://example.com/v1/rerank',
    }, composeOverlay),
    [],
  );

  assert.deepEqual(
    findComposeLocalScaffoldMismatches({
      ...composeOverlay,
      DATABASE_URL: 'postgresql://exomem@127.0.0.1:55432/custom',
    }, composeOverlay),
    ['DATABASE_URL'],
  );
});

void test('buildEnvScaffold keeps live env scaffolds minimal', () => {
  const hostDevScaffold = buildEnvScaffold({
    repoRoot: process.cwd(),
    mode: 'host-dev',
  });

  assert.match(hostDevScaffold, /^DATA_DIR=\.\/data/mu);
  assert.match(hostDevScaffold, /^DATABASE_URL=postgresql:\/\/exomem@localhost:5432\/exomem/mu);
  assert.match(hostDevScaffold, /^SHADOW_DATABASE_URL=postgresql:\/\/exomem@localhost:5432\/exomem_shadow/mu);
  assert.match(hostDevScaffold, /^EXOMEM_SETUP_MODE=host-dev$/mu);
  assert.doesNotMatch(hostDevScaffold, /^OPENAI_API_KEY=/mu);
  assert.doesNotMatch(hostDevScaffold, /^EMBEDDING_API_KEY=/mu);
  assert.doesNotMatch(hostDevScaffold, /^RERANK_ENABLED=/mu);

  const composeLocalScaffold = buildEnvScaffold({
    repoRoot: process.cwd(),
    mode: 'compose-local',
  });

  assert.match(composeLocalScaffold, /^EXOMEM_SETUP_MODE=compose-local$/mu);
  assert.match(composeLocalScaffold, /^DATABASE_URL=postgresql:\/\/exomem@127.0.0.1:55432\/exomem$/mu);
  assert.match(composeLocalScaffold, /^EXOMEM_EMBEDDINGS_ENDPOINT=http:\/\/127.0.0.1:8010\/v1\/embeddings$/mu);
  assert.doesNotMatch(composeLocalScaffold, /^OPENAI_API_KEY=/mu);
  assert.doesNotMatch(composeLocalScaffold, /^EXTERNAL_EMBEDDINGS_ENDPOINT=/mu);
  assert.doesNotMatch(composeLocalScaffold, /^EXOMEM_STACK_EMBEDDINGS_CPU=/mu);
});
