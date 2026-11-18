import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const listFilesRecursively = async (directoryPath: string): Promise<readonly string[]> => {
  const entries = await readdir(directoryPath, { withFileTypes: true });
  const nested = await Promise.all(
    entries
      .filter((entry) => !entry.name.startsWith('.'))
      .map(async (entry) => {
        const entryPath = join(directoryPath, entry.name);

        return entry.isDirectory() ? listFilesRecursively(entryPath) : [entryPath];
      }),
  );

  return nested.flat().sort((left, right) => left.localeCompare(right));
};

// An export path may name the file itself or a folder that holds it.
export const resolveExportFiles = async (
  exportPath: string,
  isExportFile: (filePath: string) => boolean,
  expectation: string,
): Promise<readonly string[]> => {
  const exportStat = await stat(exportPath).catch(() => undefined);

  if (exportStat === undefined) {
    throw new Error(`Export path "${exportPath}" does not exist (${expectation}).`);
  }

  const candidates = exportStat.isDirectory() ? await listFilesRecursively(exportPath) : [exportPath];
  const files = candidates.filter(isExportFile);

  if (files.length === 0) {
    throw new Error(`No export files found under "${exportPath}" (${expectation}).`);
  }

  return files;
};
