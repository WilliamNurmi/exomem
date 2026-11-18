import { PrismaClient } from '@prisma/client';

import { VaultReference } from './types';

// Matches each recording key "<YYYY-MM-DD>/<HH-MM-SS>" against 🎧 file:// audio
// links inside already-ingested Obsidian markdown raw items (their text_payload
// holds the exact note text, so no vault filesystem access is needed). Only the
// latest raw item per note participates, so links removed from a note stop
// counting after the next obsidian sync.
export const detectVaultReferences = async (
  prisma: PrismaClient,
  externalKeys: readonly string[],
): Promise<Readonly<Record<string, readonly VaultReference[]>>> => {
  if (externalKeys.length === 0) {
    return {};
  }

  const noteRows = await prisma.$queryRaw<
    readonly { source_path: string; text_payload: string }[]
  >`
    SELECT DISTINCT ON (ri.source_path) ri.source_path, ri.text_payload
    FROM raw_items ri
    JOIN sources s ON s.id = ri.source_id
    WHERE s.key = 'obsidian'
      AND ri.raw_type_key = 'obsidian_markdown_file'
      AND ri.deleted_at IS NULL
      AND ri.text_payload LIKE '%.m4a%'
    ORDER BY ri.source_path, ri.created_at DESC, ri.id DESC
  `;

  const requestedKeys = new Set(externalKeys.map((key) => key.normalize('NFC')));
  const referencesByKey = new Map<string, VaultReference[]>();

  noteRows.forEach((note) => {
    const noteExternalId = note.source_path.replace(/\.md$/iu, '');

    extractRecordingKeysFromNoteText(note.text_payload).forEach((recordingKey) => {
      if (!requestedKeys.has(recordingKey)) {
        return;
      }

      const existing = referencesByKey.get(recordingKey) ?? [];

      if (existing.some((reference) => reference.noteSourcePath === note.source_path)) {
        return;
      }

      referencesByKey.set(recordingKey, [
        ...existing,
        { noteExternalId, noteSourcePath: note.source_path },
      ]);
    });
  });

  return Object.fromEntries(referencesByKey);
};

const AUDIO_FILE_URL_PATTERN = /file:\/\/[^)\s]+?\.m4a/gu;
const DATE_FOLDER_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

export const extractRecordingKeysFromNoteText = (text: string): readonly string[] =>
  Array.from(text.matchAll(AUDIO_FILE_URL_PATTERN))
    .map((match) => recordingKeyFromFileUrl(match[0]))
    .filter((key): key is string => key !== null);

const recordingKeyFromFileUrl = (fileUrl: string): string | null => {
  const decoded = safeDecodeUri(fileUrl);
  const segments = decoded.split('/').filter((segment) => segment.length > 0);

  if (segments.length < 2) {
    return null;
  }

  const basename = segments[segments.length - 1];
  const dateFolder = segments[segments.length - 2];

  if (!DATE_FOLDER_PATTERN.test(dateFolder) || !basename.toLowerCase().endsWith('.m4a')) {
    return null;
  }

  return `${dateFolder}/${basename.slice(0, -'.m4a'.length)}`.normalize('NFC');
};

const safeDecodeUri = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};
