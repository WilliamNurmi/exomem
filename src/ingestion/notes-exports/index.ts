export const NOTES_EXPORT_FORMATS = ['notion', 'apple_notes'] as const;

export type NotesExportFormat = (typeof NOTES_EXPORT_FORMATS)[number];

export const isNotesExportFormat = (value: string): value is NotesExportFormat =>
  (NOTES_EXPORT_FORMATS as readonly string[]).includes(value);

export { stageNotionExport } from './notion';
