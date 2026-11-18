import { strict as assert } from 'node:assert';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// Bitrot guard for the Obsidian retrieval eval runner: --help must print
// usage without touching the database or the embedding service.
void test('obsidian retrieval eval runner responds to --help without side effects', async () => {
  const scriptPath = resolve(process.cwd(), 'dist/scripts/eval-obsidian-retrieval.js');
  const { stdout } = await execFileAsync(
    process.execPath,
    [scriptPath, '--help'],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DATABASE_URL: 'postgresql://invalid-host.invalid:5432/unreachable',
      },
      timeout: 30_000,
    },
  );

  assert.match(stdout, /eval-obsidian-retrieval\.ts/u);
  assert.match(stdout, /--mode=semantic\|lexical\|hybrid/u);
  assert.match(stdout, /obsidian-retrieval-eval-queries\.json/u);
});
