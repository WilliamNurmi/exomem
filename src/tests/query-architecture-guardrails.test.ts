import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { strict as assert } from 'node:assert';
import test from 'node:test';

const queryRoot = resolve(process.cwd(), 'src/query');

const allowedBaseReferenceFiles = new Set([
  resolve(queryRoot, 'soft-delete.ts'),
  resolve(queryRoot, 'query-prisma-client.ts'),
]);

const allowedInlineDeleteFilterFiles = new Set([
  resolve(queryRoot, 'soft-delete.ts'),
]);

const baseTableReadPattern =
  /\b(?:FROM|JOIN)\s+(?:ONLY\s+)?(?:(?:"(?:[^"]|"")+"|[a-z_][a-z0-9_]*)\s*\.\s*)*"?(sources|people|person_identities|collections|records|media_assets|raw_items)"?\b/iu;

const inlineDeleteFilterPattern = /deletedAt:\s*null|deleted_at\s+IS\s+NULL/iu;

const listTypeScriptFiles = async (directory: string): Promise<readonly string[]> => {
  const entries = await readdir(directory, {
    withFileTypes: true,
  });

  const nested = await Promise.all(
    entries.map(async (entry) => {
      const absolute = resolve(directory, entry.name);

      if (entry.isDirectory()) {
        return listTypeScriptFiles(absolute);
      }

      return entry.name.endsWith('.ts') ? [absolute] : [];
    }),
  );

  return nested.flat();
};

void test('query layer avoids direct base-table reads for soft-deletable entities', async () => {
  const files = await listTypeScriptFiles(queryRoot);

  await Promise.all(
    files
      .filter((filePath) => !allowedBaseReferenceFiles.has(filePath))
      .map(async (filePath) => {
        const contents = await readFile(filePath, 'utf8');

        assert.doesNotMatch(
          contents,
          baseTableReadPattern,
          `Expected ${filePath} to query active_* views instead of soft-deletable base tables.`,
        );
      }),
  );
});

void test('query layer keeps inline soft-delete predicates centralized', async () => {
  const files = await listTypeScriptFiles(queryRoot);

  await Promise.all(
    files
      .filter((filePath) => !allowedInlineDeleteFilterFiles.has(filePath))
      .map(async (filePath) => {
        const contents = await readFile(filePath, 'utf8');

        assert.doesNotMatch(
          contents,
          inlineDeleteFilterPattern,
          `Expected ${filePath} to use central soft-delete helpers instead of inline predicates.`,
        );
      }),
  );
});
