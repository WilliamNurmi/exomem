import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import test from 'node:test';

import {
  assertDemoDatabaseUrl,
  DEMO_OWNER_NAME,
  DEMO_PEOPLE,
  resolveDemoCorpusPaths,
} from '../demo/corpus';
import { buildDemoIngestPlan } from '../demo/seed-plan';

const requireFromHere = createRequire(__filename);

const demoEnv = requireFromHere('../../scripts/lib/demo-env.cjs') as {
  readonly buildDemoEnvContent: (
    ownerEnvContent: string,
    options: { readonly token: string; readonly generatedAt: Date },
  ) => string;
  readonly toDemoDatabaseUrl: (connectionString: string) => string;
};
const { parseEnvContent } = requireFromHere('../../scripts/lib/bootstrap.cjs') as {
  readonly parseEnvContent: (content: string) => Readonly<Record<string, string>>;
};

const PATHS = resolveDemoCorpusPaths();

const listFiles = (directory: string): readonly string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(directory, entry.name)) : [join(directory, entry.name)],
  );

interface MessengerThreadFile {
  readonly participants: readonly { readonly name: string }[];
  readonly messages: readonly { readonly sender_name: string; readonly timestamp_ms: number }[];
}

void test('demo corpus only mentions the synthetic cast', () => {
  const cast = new Set<string>(DEMO_PEOPLE);
  const threads = listFiles(PATHS.messengerExportDirectory)
    .filter((file) => file.endsWith('message_1.json'))
    .map((file) => JSON.parse(readFileSync(file, 'utf8')) as MessengerThreadFile);
  const transcripts = listFiles(PATHS.recordingsHandoffDirectory).map(
    (file) => JSON.parse(readFileSync(file, 'utf8')) as { readonly speakers: readonly { readonly name: string }[] },
  );
  const peopleNotes = listFiles(join(PATHS.obsidianVaultDirectory, 'People')).map((file) =>
    relative(join(PATHS.obsidianVaultDirectory, 'People'), file).replace(/\.md$/u, ''),
  );

  assert.ok(threads.length >= 4);
  threads.forEach((thread) => {
    thread.participants.forEach((participant) => { assert.ok(cast.has(participant.name), participant.name); });
    thread.messages.forEach((message) => { assert.ok(cast.has(message.sender_name), message.sender_name); });
    assert.ok(thread.participants.some((participant) => participant.name === DEMO_OWNER_NAME));
  });
  transcripts.forEach((transcript) =>
    { transcript.speakers.forEach((speaker) => { assert.equal(speaker.name, DEMO_OWNER_NAME); }); },
  );
  peopleNotes.forEach((name) => { assert.ok(cast.has(name), name); });
});

void test('demo messenger threads are newest-first like a real export', () => {
  listFiles(PATHS.messengerExportDirectory)
    .filter((file) => file.endsWith('message_1.json'))
    .forEach((file) => {
      const timestamps = (JSON.parse(readFileSync(file, 'utf8')) as MessengerThreadFile).messages.map(
        (message) => message.timestamp_ms,
      );

      assert.deepEqual(timestamps, [...timestamps].sort((left, right) => right - left), file);
    });
});

void test('demo ingest plan runs every demo source against the corpus', () => {
  const plan = buildDemoIngestPlan({
    paths: PATHS,
    messengerArchive: { sourceDirectory: '/staging/facebook', archivePath: '/staging/facebook/demo.zip' },
    appleMessagesDatabasePath: '/staging/apple-messages/chat.db',
    notionStagingDirectory: '/staging/notion-vault',
    deterministicEmbeddings: true,
  });

  assert.deepEqual(
    plan.map((step) => step.packageScript),
    [
      'ingest:messenger',
      'ingest:obsidian',
      'ingest:recordings',
      'ingest:whatsapp',
      'ingest:telegram',
      'ingest:apple-messages',
      'ingest:notion',
      'ingest:apple-notes',
      'ingest:apple-music',
      'ingest:lastfm',
      'ingest:spotify',
    ],
  );
  assert.ok(plan[0].args.includes(`--primary-user-name=${DEMO_OWNER_NAME}`));
  assert.ok(plan[1].args.includes(`--vault-path=${PATHS.obsidianVaultDirectory}`));
  assert.ok(plan[1].args.includes('--llm-owned-path-prefixes='));
  assert.ok(plan[2].args.includes(`--handoff-dir=${PATHS.recordingsHandoffDirectory}`));
  assert.ok(plan[3].args.includes(`--source-dir=${PATHS.whatsAppExportDirectory}`));
  assert.ok(plan[5].args.includes('--source-dir=/staging/apple-messages/chat.db'));
  assert.ok(plan[6].args.includes('--notes-staging-path=/staging/notion-vault'));
  assert.ok(plan[7].args.includes(`--vault-path=${PATHS.appleNotesExportDirectory}`));
  plan.forEach((step) => { assert.ok(step.args.includes('--embedding-backend-type=deterministic')); });
});

void test('demo seeding refuses databases without the _demo suffix', () => {
  assert.equal(assertDemoDatabaseUrl('postgresql://exomem@localhost:5432/exomem_demo'), 'exomem_demo');
  ['exomem', 'exomem_demo_archive'].forEach((databaseName) => {
    assert.throws(
      () => assertDemoDatabaseUrl(`postgresql://exomem@localhost:5432/${databaseName}`),
      new RegExp(`Refusing to use database "${databaseName}" as the demo workspace`, 'u'),
    );
  });
});

void test('demo:init always derives a distinct _demo sibling database', () => {
  assert.equal(demoEnv.toDemoDatabaseUrl('postgresql://exomem@localhost:5432/exomem'), 'postgresql://exomem@localhost:5432/exomem_demo');
  assert.equal(
    demoEnv.toDemoDatabaseUrl('postgresql://exomem@localhost:5432/exomem_demo_archive'),
    'postgresql://exomem@localhost:5432/exomem_demo_archive_demo',
    'a personal database whose name mentions demo is still not the demo database',
  );
});

void test('demo env points at a demo database, its own port and token, and drops owner paths', () => {
  const content = demoEnv.buildDemoEnvContent(
    [
      'DATABASE_URL=postgresql://exomem@localhost:5432/exomem',
      'SHADOW_DATABASE_URL=postgresql://exomem@localhost:5432/exomem_shadow',
      'EXOMEM_MCP_TOKEN=owner-token-owner-token-owner-token-1234',
      '# owner comment naming Owner Name',
      'OBSIDIAN_VAULT_PATH=/Users/owner/Vault',
      'RECORDINGS_PRIMARY_SPEAKER_NAME=Owner',
      'EXOMEM_PRIMARY_USER_NAME=Owner Name',
      'EXOMEM_EMBEDDINGS_ENDPOINT=http://127.0.0.1:8000/v1/embeddings',
      '',
    ].join('\n'),
    { token: 'demo-token-demo-token-demo-token-123456', generatedAt: new Date('2026-11-01T00:00:00Z') },
  );
  const environment = parseEnvContent(content);

  assert.equal(environment.DATABASE_URL, 'postgresql://exomem@localhost:5432/exomem_demo');
  assert.equal(environment.SHADOW_DATABASE_URL, 'postgresql://exomem@localhost:5432/exomem_shadow_demo');
  assert.equal(environment.EXOMEM_MCP_TOKEN, 'demo-token-demo-token-demo-token-123456');
  assert.equal(environment.EXOMEM_MCP_DEMO_MODE, 'true');
  assert.equal(environment.EXOMEM_MCP_HTTP_PORT, '7412');
  assert.equal(environment.EXOMEM_FEEDBACK_LOG_PATH, 'docs/dogfooding-log.demo.md');
  assert.equal(environment.EXOMEM_LINK_STATE_PATH, 'local/link.demo.json');
  assert.equal(environment.EXOMEM_EMBEDDINGS_ENDPOINT, 'http://127.0.0.1:8000/v1/embeddings');
  ['OBSIDIAN_VAULT_PATH', 'RECORDINGS_PRIMARY_SPEAKER_NAME', 'EXOMEM_PRIMARY_USER_NAME'].forEach((key) =>
    { assert.equal(environment[key], undefined, key); },
  );
  assert.ok(!content.includes('owner-token'));
  assert.ok(!content.includes('Owner'));
});
