import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { getPublicParameterRegistry, mergeExtensionParameterTargets } from '../config/parameter-registry';
import { describeExtensions, discoverExtensions, resolveExtensionCommand } from '../extensions/manifest';

interface ExtensionFixture {
  readonly name: string;
  readonly manifest?: unknown;
  readonly files?: Readonly<Record<string, string>>;
}

const withExtensions = (fixtures: readonly ExtensionFixture[], run: (extensionsDirectory: string) => void): void => {
  const extensionsDirectory = mkdtempSync(join(tmpdir(), 'exomem-extensions-test-'));

  try {
    fixtures.forEach((fixture) => {
      const directory = join(extensionsDirectory, fixture.name);

      mkdirSync(directory, { recursive: true });

      if (fixture.manifest !== undefined) {
        writeFileSync(join(directory, 'extension.json'), JSON.stringify(fixture.manifest));
      }

      Object.entries(fixture.files ?? {}).forEach(([fileName, content]) => {
        writeFileSync(join(directory, fileName), content);
      });
    });
    run(extensionsDirectory);
  } finally {
    rmSync(extensionsDirectory, { recursive: true, force: true });
  }
};

const digestManifest = {
  description: 'Weekly digest',
  commands: { 'digest:weekly': { script: 'weekly-digest.ts', description: 'Write the digest note' } },
};

const digestTargets = {
  targets: {
    weekly_digest: {
      name: 'Weekly digest',
      description: 'Configuration parameters for the weekly digest',
      parameters: [
        {
          key: 'journalFolder',
          cliFlag: 'journal-folder',
          type: 'string',
          envVars: ['WEEKLY_DIGEST_JOURNAL_FOLDER'],
          default: 'Journal',
          description: 'Vault folder the digest notes are written into.',
        },
      ],
    },
  },
};

void test('a checkout without an extensions folder has no extensions', () => {
  const extensions = discoverExtensions(join(tmpdir(), 'exomem-extensions-test-missing'));

  assert.deepEqual(extensions, []);
  assert.match(describeExtensions(extensions), /No private extensions found/u);
});

void test('extensions are discovered from their manifests and expose runnable commands', () => {
  withExtensions(
    [
      {
        name: 'digest',
        manifest: digestManifest,
        files: { 'weekly-digest.ts': '', 'parameters.json': JSON.stringify(digestTargets) },
      },
      { name: '.git' },
    ],
    (extensionsDirectory) => {
      const extensions = discoverExtensions(extensionsDirectory);
      const command = resolveExtensionCommand(extensions, 'digest:weekly');

      assert.deepEqual(
        extensions.map((extension) => extension.name),
        ['digest'],
      );
      assert.equal(extensions[0]?.parametersPath, join(extensionsDirectory, 'digest', 'parameters.json'));
      assert.equal(command.scriptPath, join(extensionsDirectory, 'digest', 'weekly-digest.ts'));
      assert.match(describeExtensions(extensions), /pnpm ext digest:weekly {2}Write the digest note/u);
      assert.throws(() => resolveExtensionCommand(extensions, 'digest:daily'), /Unknown extension command "digest:daily"/u);
    },
  );
});

void test('broken extensions fail fast', () => {
  withExtensions([{ name: 'digest', files: { 'weekly-digest.ts': '' } }], (extensionsDirectory) => {
    assert.throws(() => discoverExtensions(extensionsDirectory), /has no extension\.json/u);
  });

  withExtensions([{ name: 'digest', manifest: digestManifest }], (extensionsDirectory) => {
    assert.throws(() => discoverExtensions(extensionsDirectory), /missing script or one outside its folder/u);
  });

  withExtensions(
    [
      {
        name: 'digest',
        manifest: {
          ...digestManifest,
          commands: { 'digest:weekly': { script: '../other/weekly-digest.ts', description: 'Escapes its folder' } },
        },
      },
      { name: 'other', manifest: digestManifest, files: { 'weekly-digest.ts': '' } },
    ],
    (extensionsDirectory) => {
      assert.throws(() => discoverExtensions(extensionsDirectory), /missing script or one outside its folder/u);
    },
  );

  withExtensions(
    [
      { name: 'digest', manifest: digestManifest, files: { 'weekly-digest.ts': '' } },
      { name: 'digest-copy', manifest: digestManifest, files: { 'weekly-digest.ts': '' } },
    ],
    (extensionsDirectory) => {
      assert.throws(
        () => discoverExtensions(extensionsDirectory),
        /Extension commands must be unique: "digest:weekly" \(digest, digest-copy\)/u,
      );
    },
  );
});

void test('extension parameter targets join the registry without touching the public one', () => {
  withExtensions(
    [{ name: 'digest', files: { 'parameters.json': JSON.stringify(digestTargets) } }],
    (extensionsDirectory) => {
      const publicRegistry = getPublicParameterRegistry();
      const parametersPath = join(extensionsDirectory, 'digest', 'parameters.json');
      const merged = mergeExtensionParameterTargets(publicRegistry, [parametersPath]);

      assert.equal(merged.targets.weekly_digest?.parameters[0]?.key, 'journalFolder');
      assert.equal(merged.targets.messenger_ingest, publicRegistry.targets.messenger_ingest);
      assert.equal(publicRegistry.targets.weekly_digest, undefined);
      assert.throws(
        () => mergeExtensionParameterTargets(publicRegistry, [parametersPath, parametersPath]),
        /redefines parameter target "weekly_digest"/u,
      );
    },
  );

  withExtensions(
    [
      {
        name: 'digest',
        files: {
          'parameters.json': JSON.stringify({
            targets: { messenger_ingest: digestTargets.targets.weekly_digest },
          }),
        },
      },
    ],
    (extensionsDirectory) => {
      assert.throws(
        () =>
          mergeExtensionParameterTargets(getPublicParameterRegistry(), [
            join(extensionsDirectory, 'digest', 'parameters.json'),
          ]),
        /redefines parameter target "messenger_ingest"/u,
      );
    },
  );
});

void test('the generated public artifacts never describe extension targets', () => {
  const publicTargetKeys = Object.keys(getPublicParameterRegistry().targets);

  assert.ok(publicTargetKeys.includes('messenger_ingest'));
  assert.ok(!publicTargetKeys.includes('weekly_digest'));
});
