import { readdir, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, resolve } from 'node:path';

export const discoverRoamExportPath = async (options: {
  readonly sourceDirectoryPath: string;
  readonly exportFilePath?: string;
  readonly fileNameContains?: string;
}): Promise<string> => {
  const explicitPath = options.exportFilePath;

  if (explicitPath !== undefined) {
    return resolveExplicitRoamExportPath(options.sourceDirectoryPath, explicitPath);
  }

  const jsonCandidates = await listRoamJsonCandidates(options.sourceDirectoryPath);
  const filteredCandidates = applyFileNameFilter(
    jsonCandidates,
    options.fileNameContains,
  );

  if (filteredCandidates.length === 0) {
    const suffix =
      options.fileNameContains === undefined
        ? ''
        : ` matching "${options.fileNameContains}"`;

    throw new Error(
      `No Roam export JSON files found under "${options.sourceDirectoryPath}"${suffix}.`,
    );
  }

  if (filteredCandidates.length > 1) {
    const candidateList = filteredCandidates.map((candidate) => `  - ${candidate}`).join('\n');

    throw new Error(
      `Expected exactly one Roam export JSON file under "${options.sourceDirectoryPath}" but found ${filteredCandidates.length}. Pass --export-file-path or --file-name-contains to disambiguate.\n${candidateList}`,
    );
  }

  return filteredCandidates[0];
};

const resolveExplicitRoamExportPath = async (
  sourceDirectoryPath: string,
  exportFilePath: string,
): Promise<string> => {
  const candidates = isAbsolute(exportFilePath)
    ? [exportFilePath]
    : [resolve(join(sourceDirectoryPath, exportFilePath)), resolve(exportFilePath)];

  const resolvedCandidate = (
    await Promise.all(
      candidates.map(async (candidate) => {
        try {
          await ensureFileExists(candidate);

          return candidate;
        } catch {
          return null;
        }
      }),
    )
  ).find((candidate): candidate is string => candidate !== null);

  if (resolvedCandidate === undefined) {
    throw new Error(
      `Could not resolve Roam export file path "${exportFilePath}" as an absolute path or relative to "${sourceDirectoryPath}".`,
    );
  }

  if (!resolvedCandidate.endsWith('.json')) {
    throw new Error(
      `Roam export file must be a .json file, received "${resolvedCandidate}".`,
    );
  }

  return resolvedCandidate;
};

const listRoamJsonCandidates = async (
  sourceDirectoryPath: string,
): Promise<readonly string[]> => {
  const directoryEntries = await readdir(sourceDirectoryPath, {
    withFileTypes: true,
  });

  return directoryEntries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => resolve(join(sourceDirectoryPath, entry.name)))
    .sort((left, right) => left.localeCompare(right));
};

const applyFileNameFilter = (
  candidates: readonly string[],
  fileNameContains: string | undefined,
): readonly string[] => {
  if (fileNameContains === undefined || fileNameContains.trim().length === 0) {
    return candidates;
  }

  const normalizedFilter = fileNameContains.toLowerCase();

  return candidates.filter((candidate) =>
    basename(candidate).toLowerCase().includes(normalizedFilter),
  );
};

const ensureFileExists = async (path: string): Promise<void> => {
  const stats = await stat(path);

  if (!stats.isFile()) {
    throw new Error(`Expected a file at "${path}".`);
  }
};
