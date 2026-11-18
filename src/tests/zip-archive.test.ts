import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  open,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import {
  readZipTextFile,
  resolveArchivePath,
} from '../ingestion/shared/zip-archive';

const execFileAsync = promisify(execFile);

void test('resolveArchivePath prefers source-dir resolution for relative explicit paths', async () => {
  const sourceDirectoryPath = await mkdtemp(join(tmpdir(), 'zip-archive-source-'));
  const uniqueFileName = `preferred-${Date.now()}-${Math.random().toString(16).slice(2)}.zip`;
  const sourceRelativePath = join(sourceDirectoryPath, uniqueFileName);
  const cwdRelativePath = join(process.cwd(), uniqueFileName);

  await writeFile(sourceRelativePath, '', 'utf8');
  await writeFile(cwdRelativePath, 'unexpected cwd archive', 'utf8');

  try {
    const resolved = await resolveArchivePath(sourceDirectoryPath, uniqueFileName);

    assert.equal(resolved, sourceRelativePath);
  } finally {
    await rm(sourceDirectoryPath, {
      recursive: true,
      force: true,
    });
    await rm(cwdRelativePath, {
      force: true,
    });
  }
});

void test('readZipTextFile streams archive members larger than the old maxBuffer cap', async () => {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), 'zip-archive-large-member-'));
  const stagingDirectory = join(temporaryDirectory, 'staging');
  const archivePath = join(temporaryDirectory, 'large-member.zip');
  const largeMemberPath = join(stagingDirectory, 'large.txt');
  const largeMemberSizeBytes = 128 * 1024 * 1024 + 1;

  try {
    await mkdir(stagingDirectory, {
      recursive: true,
    });
    const fileHandle = await open(largeMemberPath, 'w');

    try {
      await fileHandle.truncate(largeMemberSizeBytes);
    } finally {
      await fileHandle.close();
    }

    await execFileAsync('zip', ['-q', archivePath, 'large.txt'], {
      cwd: stagingDirectory,
    });

    const content = await readZipTextFile(archivePath, 'large.txt');

    assert.equal(content.length, largeMemberSizeBytes);
    assert.equal(content.charCodeAt(0), 0);
    assert.equal(content.charCodeAt(content.length - 1), 0);
  } finally {
    await rm(temporaryDirectory, {
      recursive: true,
      force: true,
    });
  }
});
