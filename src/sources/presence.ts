import { readdirSync, statSync } from 'fs';
import { isAbsolute, join, resolve } from 'path';

import { SourceDefinition } from './registry';

export interface SourcePresence {
  readonly present: boolean;
  readonly location: string;
  readonly matchedFileCount: number;
  readonly sampleFiles: readonly string[];
}

const MAX_SCANNED_ENTRIES = 20_000;
const SAMPLE_FILE_COUNT = 3;

// A source is "active by presence" when its export files exist where ingestion
// looks for them. Scans are bounded so a huge vault never stalls a status check.
export const detectSourcePresence = (
  definition: SourceDefinition,
  input: {
    readonly dataDirectory: string;
    readonly environment: NodeJS.ProcessEnv;
    readonly repositoryRoot: string;
  },
): SourcePresence => {
  const location = resolvePresenceLocation(definition, input);
  const matches = listMatchingFiles({
    directory: location,
    fileNamePattern: definition.presence.fileNamePattern,
    recursive: definition.presence.recursive,
  });

  return {
    present: matches.length > 0,
    location,
    matchedFileCount: matches.length,
    sampleFiles: matches.slice(0, SAMPLE_FILE_COUNT),
  };
};

const resolvePresenceLocation = (
  definition: SourceDefinition,
  input: {
    readonly dataDirectory: string;
    readonly environment: NodeJS.ProcessEnv;
    readonly repositoryRoot: string;
  },
): string => {
  const dataDirectory = isAbsolute(input.dataDirectory)
    ? input.dataDirectory
    : resolve(input.repositoryRoot, input.dataDirectory);

  if (definition.presence.kind === 'files-in-data-directory') {
    return join(dataDirectory, definition.dataDirectoryName);
  }

  const configured = input.environment[definition.presence.envVar]?.trim();

  return configured !== undefined && configured.length > 0
    ? resolve(input.repositoryRoot, configured)
    : join(dataDirectory, definition.presence.fallbackDataSubdirectory);
};

const listMatchingFiles = (input: {
  readonly directory: string;
  readonly fileNamePattern: RegExp;
  readonly recursive: boolean;
}): readonly string[] => {
  // Breadth-first walk with an explicit budget; the queue is local to this scan.
  const mutatingQueue: string[] = [input.directory];
  const matches: string[] = [];
  const budget = {
    remaining: MAX_SCANNED_ENTRIES,
  };

  while (mutatingQueue.length > 0 && budget.remaining > 0) {
    const directory = mutatingQueue.shift() as string;
    const entries = readDirectorySafely(directory);

    entries.forEach((entry) => {
      budget.remaining -= 1;

      if (budget.remaining < 0 || entry.startsWith('.')) {
        return;
      }

      const path = join(directory, entry);
      const isDirectory = isDirectorySafely(path);

      if (isDirectory && input.recursive) {
        mutatingQueue.push(path);
      } else if (!isDirectory && input.fileNamePattern.test(entry)) {
        matches.push(path);
      }
    });
  }

  return matches;
};

const readDirectorySafely = (directory: string): readonly string[] => {
  try {
    return readdirSync(directory).sort();
  } catch {
    return [];
  }
};

const isDirectorySafely = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
