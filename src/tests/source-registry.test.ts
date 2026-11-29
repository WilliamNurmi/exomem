import { isChatExportFormat } from '../ingestion/chat-exports';
import { strict as assert } from 'node:assert';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { getTargetParameterDefinitionMap } from '../config/parameter-registry';
import { appleMessagesIngestor } from '../ingestion/apple-messages/ingester';
import { facebookMessengerIngestor } from '../ingestion/facebook-messenger/ingester';
import { locationIngestor } from '../ingestion/location/ingester';
import { obsidianIngestor } from '../ingestion/obsidian/ingester';
import { recordingsIngestor } from '../ingestion/recordings/ingester';
import { roamIngestor } from '../ingestion/roam/ingester';
import { twitterIngestor } from '../ingestion/twitter/ingester';
import { detectSourcePresence } from '../sources/presence';
import { getSourceDefinition, listImportableSources, SOURCE_REGISTRY } from '../sources/registry';
import { renderSourcesDocument } from '../sources/render';

const REPOSITORY_ROOT = resolve(process.cwd());

void test('source registry keys and data directories are unique', () => {
  const keys = SOURCE_REGISTRY.map((definition) => definition.key);
  const directories = SOURCE_REGISTRY.map((definition) => definition.dataDirectoryName);

  assert.equal(new Set(keys).size, keys.length);
  assert.equal(new Set(directories).size, directories.length);
});

void test('every registry doc exists and every docs/sources/<source>/*.md is referenced', () => {
  const referenced = new Set(SOURCE_REGISTRY.flatMap((definition) => definition.docs));

  referenced.forEach((doc) => {
    assert.ok(existsSync(join(REPOSITORY_ROOT, doc)), `${doc} exists`);
  });

  const sourceDocs = readdirSync(join(REPOSITORY_ROOT, 'docs/sources'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) =>
      readdirSync(join(REPOSITORY_ROOT, 'docs/sources', entry.name))
        .filter((file) => file.endsWith('.md'))
        .map((file) => `docs/sources/${entry.name}/${file}`),
    );

  sourceDocs.forEach((doc) => {
    assert.ok(referenced.has(doc), `${doc} is referenced by a registry entry`);
  });
});

void test('importable sources map to package scripts, parameter targets and default directories', () => {
  const packageScripts = (JSON.parse(readFileSync(join(REPOSITORY_ROOT, 'package.json'), 'utf8')) as {
    readonly scripts: Readonly<Partial<Record<string, string>>>;
  }).scripts;

  listImportableSources().forEach((definition) => {
    assert.ok(definition.ingest !== undefined, `${definition.key} has an ingest entry`);

    const scriptName = definition.ingest.command.replace(/^pnpm /u, '');

    assert.ok(packageScripts[scriptName] !== undefined, `package.json has ${scriptName}`);

    const parameters = getTargetParameterDefinitionMap(definition.ingest.parameterTarget);
    const sourceDirectory = parameters.sourceDirectoryPath;

    // Chat exports share the Messenger target and take their default folder from the registry instead.
    if (sourceDirectory !== undefined && !isChatExportFormat(definition.key)) {
      assert.equal(sourceDirectory.default, `data/${definition.dataDirectoryName}`, `${definition.key} source directory default`);
    }
  });
});

void test('ingesters take their identity from the registry', () => {
  [appleMessagesIngestor, facebookMessengerIngestor, twitterIngestor, roamIngestor, obsidianIngestor, recordingsIngestor, locationIngestor].forEach((ingestor) => {
    const definition = getSourceDefinition(ingestor.sourceKey);

    assert.equal(ingestor.sourceName, definition.displayName);
    assert.equal(ingestor.sourceCategoryKey, definition.categoryKey);
    assert.equal(ingestor.sourceDescription, definition.description);
    assert.notEqual(definition.status, 'export-only');
  });
});

void test('sources that need an external tool name it in their requirements', () => {
  const needingTools = SOURCE_REGISTRY.filter((definition) => definition.status === 'needs-external-tool');

  needingTools.forEach((definition) => {
    assert.ok((definition.ingest?.requirements ?? '').length > 0, `${definition.key} states what it needs`);
  });
});

void test('docs/sources.md is generated from the registry', () => {
  assert.equal(
    readFileSync(join(REPOSITORY_ROOT, 'docs/sources.md'), 'utf8'),
    `${renderSourcesDocument()}\n`,
    'run pnpm sources:docs',
  );
});

void test('presence detection honours configured directories', () => {
  const obsidian = getSourceDefinition('obsidian');
  const fallback = detectSourcePresence(obsidian, {
    dataDirectory: join(REPOSITORY_ROOT, 'data'),
    environment: {},
    repositoryRoot: REPOSITORY_ROOT,
  });

  assert.equal(fallback.location, join(REPOSITORY_ROOT, 'data/obsidian'));

  const configured = detectSourcePresence(obsidian, {
    dataDirectory: join(REPOSITORY_ROOT, 'data'),
    environment: {
      OBSIDIAN_VAULT_PATH: 'src/tests/fixtures/obsidian-vault',
    },
    repositoryRoot: REPOSITORY_ROOT,
  });

  assert.equal(configured.present, true);
  assert.ok(configured.matchedFileCount >= 3);
});
