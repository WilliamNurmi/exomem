import { strict as assert } from 'node:assert';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { discoverRoamExportPath } from '../ingestion/roam/discovery';

void test('discoverRoamExportPath resolves single json candidate', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'roam-discovery-'));
  const filePath = join(dir, 'graph.json');

  await writeFile(filePath, '[]', 'utf8');

  const resolved = await discoverRoamExportPath({
    sourceDirectoryPath: dir,
  });

  assert.equal(resolved, filePath);
});

void test('discoverRoamExportPath rejects ambiguous candidates', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'roam-discovery-'));

  await writeFile(join(dir, 'a.json'), '[]', 'utf8');
  await writeFile(join(dir, 'b.json'), '[]', 'utf8');

  await assert.rejects(() =>
    discoverRoamExportPath({
      sourceDirectoryPath: dir,
    }),
  );
});

void test('discoverRoamExportPath prefers source-dir resolution for relative explicit paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'roam-discovery-'));
  const uniqueFileName = `preferred-${Date.now()}-${Math.random().toString(16).slice(2)}.json`;
  const sourceRelativePath = join(dir, uniqueFileName);
  const cwdRelativePath = join(process.cwd(), uniqueFileName);

  await writeFile(sourceRelativePath, '[]', 'utf8');
  await writeFile(cwdRelativePath, '[{"unexpected":"cwd"}]', 'utf8');

  try {
    const resolved = await discoverRoamExportPath({
      sourceDirectoryPath: dir,
      exportFilePath: uniqueFileName,
    });

    assert.equal(resolved, sourceRelativePath);
  } finally {
    await rm(cwdRelativePath, { force: true });
  }
});

void test('discoverRoamExportPath filters by filename instead of directory path', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'roam-discovery-'));
  const nonMatching = join(dir, 'a.json');
  const matching = join(dir, 'target-roam-export.json');

  await writeFile(nonMatching, '[]', 'utf8');
  await writeFile(matching, '[]', 'utf8');

  const resolved = await discoverRoamExportPath({
    sourceDirectoryPath: dir,
    fileNameContains: 'roam',
  });

  assert.equal(resolved, matching);
});

void test('discoverRoamExportPath ignores .json directories in auto-discovery', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'roam-discovery-'));
  const exportFile = join(dir, 'graph.json');

  await mkdir(join(dir, 'not-a-file.json'));
  await writeFile(exportFile, '[]', 'utf8');

  const resolved = await discoverRoamExportPath({
    sourceDirectoryPath: dir,
  });

  assert.equal(resolved, exportFile);
});
