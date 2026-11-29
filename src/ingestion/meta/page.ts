import { basename } from 'node:path';
import type { SyncRawItemDraft } from '../engine';
import { sha256Hex } from '../shared/hash';

export function metaPage(
  rawTypeKey: string,
  sourcePath: string,
  text: string,
  payload: unknown,
  archive: string,
  zipEntry = sourcePath
): SyncRawItemDraft {
  return {
    rawTypeKey,
    sourcePath,
    sha256: sha256Hex(text),
    payloadJson: payload,
    filePath: basename(archive),
    mimeType: 'application/json',
    fileSizeBytes: Buffer.byteLength(text),
    metadata: { zip_entry: zipEntry },
  };
}
