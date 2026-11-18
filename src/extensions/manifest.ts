import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join, resolve } from 'path';

import { z } from 'zod';

import { REPOSITORY_ROOT } from '../config/repository-paths';

// Private extensions hold personal customisations: code that encodes one
// person's conventions and therefore stays out of git (docs/extensions.md).
// Extensions may import public modules; public modules never import extensions.
export const EXTENSIONS_DIRECTORY = resolve(REPOSITORY_ROOT, 'private/extensions');

const MANIFEST_FILE_NAME = 'extension.json';
const PARAMETERS_FILE_NAME = 'parameters.json';

const extensionManifestSchema = z.strictObject({
  description: z.string().min(1),
  commands: z.record(
    z.string().regex(/^[a-z][a-z0-9:-]*$/u, 'command names are lower-case words joined by ":" or "-"'),
    z.strictObject({
      // Path of the TypeScript entry point, relative to the extension folder.
      script: z.string().min(1),
      description: z.string().min(1),
    }),
  ),
});

export interface ExtensionCommand {
  readonly name: string;
  readonly extensionName: string;
  readonly description: string;
  readonly scriptPath: string;
}

export interface ExtensionDefinition {
  readonly name: string;
  readonly directory: string;
  readonly description: string;
  readonly commands: readonly ExtensionCommand[];
  // Optional parameter targets merged into the parameter registry at load time.
  readonly parametersPath: string | null;
}

export const discoverExtensions = (
  extensionsDirectory: string = EXTENSIONS_DIRECTORY,
): readonly ExtensionDefinition[] => {
  const extensions = listExtensionDirectories(extensionsDirectory).map((name) =>
    readExtensionDefinition(name, join(extensionsDirectory, name)),
  );

  assertUniqueCommandNames(extensions);

  return extensions;
};

export const resolveExtensionCommand = (
  extensions: readonly ExtensionDefinition[],
  commandName: string,
): ExtensionCommand => {
  const command = extensions
    .flatMap((extension) => extension.commands)
    .find((candidate) => candidate.name === commandName);

  if (command === undefined) {
    throw new Error(`Unknown extension command "${commandName}".\n${describeExtensions(extensions)}`);
  }

  return command;
};

export const describeExtensions = (extensions: readonly ExtensionDefinition[]): string =>
  extensions.length === 0
    ? `No private extensions found in ${EXTENSIONS_DIRECTORY} (see docs/extensions.md).`
    : extensions
        .flatMap((extension) => [
          `${extension.name}: ${extension.description}`,
          ...extension.commands.map((command) => `  pnpm ext ${command.name}  ${command.description}`),
        ])
        .join('\n');

const listExtensionDirectories = (extensionsDirectory: string): readonly string[] =>
  existsSync(extensionsDirectory)
    ? readdirSync(extensionsDirectory)
        .filter((name) => !name.startsWith('.'))
        .filter((name) => statSync(join(extensionsDirectory, name)).isDirectory())
        .sort()
    : [];

const readExtensionDefinition = (name: string, directory: string): ExtensionDefinition => {
  const manifestPath = join(directory, MANIFEST_FILE_NAME);

  if (!existsSync(manifestPath)) {
    throw new Error(`Extension "${name}" has no ${MANIFEST_FILE_NAME} (${manifestPath}).`);
  }

  const parsed = extensionManifestSchema.safeParse(JSON.parse(readFileSync(manifestPath, 'utf8')));

  if (!parsed.success) {
    throw new Error(`Invalid ${manifestPath}: ${parsed.error.message}`);
  }

  const parametersPath = join(directory, PARAMETERS_FILE_NAME);

  return {
    name,
    directory,
    description: parsed.data.description,
    commands: Object.entries(parsed.data.commands).map(([commandName, command]) =>
      toExtensionCommand({ commandName, extensionName: name, directory, ...command }),
    ),
    parametersPath: existsSync(parametersPath) ? parametersPath : null,
  };
};

const toExtensionCommand = (input: {
  readonly commandName: string;
  readonly extensionName: string;
  readonly directory: string;
  readonly script: string;
  readonly description: string;
}): ExtensionCommand => {
  const scriptPath = resolve(input.directory, input.script);

  if (!scriptPath.startsWith(`${input.directory}/`) || !existsSync(scriptPath)) {
    throw new Error(
      `Extension "${input.extensionName}" command "${input.commandName}" points at a missing script or one outside its folder: ${input.script}`,
    );
  }

  return {
    name: input.commandName,
    extensionName: input.extensionName,
    description: input.description,
    scriptPath,
  };
};

const assertUniqueCommandNames = (extensions: readonly ExtensionDefinition[]): void => {
  const owners = extensions
    .flatMap((extension) => extension.commands)
    .reduce<Readonly<Record<string, readonly string[]>>>(
      (accumulator, command) => ({
        ...accumulator,
        [command.name]: [...(accumulator[command.name] ?? []), command.extensionName],
      }),
      {},
    );
  const duplicates = Object.entries(owners).filter(([, extensionNames]) => extensionNames.length > 1);

  if (duplicates.length > 0) {
    throw new Error(
      `Extension commands must be unique: ${duplicates
        .map(([commandName, extensionNames]) => `"${commandName}" (${extensionNames.join(', ')})`)
        .join('; ')}`,
    );
  }
};
