import { readZipTextFile } from './archive';
import {
  MessengerArchiveDescriptor,
  ParsedConversationFile,
} from './types';
import { parseConversationFile } from './validation';

export const loadConversationFiles = async (
  descriptor: MessengerArchiveDescriptor,
): Promise<readonly ParsedConversationFile[]> =>
  descriptor.messageJsonPaths
    .slice()
    .sort((left, right) => left.localeCompare(right))
    .reduce<Promise<readonly ParsedConversationFile[]>>(async (promise, archivePath) => {
      const currentFiles = await promise;
      const rawJson = await readZipTextFile(descriptor.archivePath, archivePath);
      const parsed = parseConversationFile(archivePath, rawJson, descriptor.archivePath);

      return [...currentFiles, parsed];
    }, Promise.resolve([]));
