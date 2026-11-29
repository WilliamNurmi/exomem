import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { TextDecoder } from 'node:util';

import { sha256Hex } from '../shared/hash';

import { readLocationGpx } from './gpx';
import { LocationObservation, readLocationJson } from './observation';

export interface LocationExport {
  readonly filename: string;
  readonly sha256: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly text: string;
  readonly observations: readonly LocationObservation[];
}

interface LocationFileReader {
  readonly mimeType: string;
  readonly parse: (text: string, filename: string) => readonly LocationObservation[];
}

const readers = new Map([
  ['.json', { parse: readLocationJson, mimeType: 'application/json' }],
  ['.gpx', { parse: readLocationGpx, mimeType: 'application/gpx+xml' }],
]);

const readExport = async (path: string, reader: LocationFileReader): Promise<LocationExport> => {
  const filename = basename(path);
  const bytes = await readFile(path);
  try {
    // Preserve the BOM in the raw item, including when the parser consumes it.
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    const observations = reader.parse(text.replace(/^\uFEFF/u, ''), filename);
    return {
      filename,
      sha256: sha256Hex(text),
      text,
      mimeType: reader.mimeType,
      byteLength: bytes.length,
      observations,
    };
  } catch (error) {
    if (error instanceof SyntaxError)
      throw new Error(`${filename}: invalid JSON. Check the file is a complete export.`);
    if (error instanceof TypeError) throw new Error(`${filename}: expected a UTF-8 export.`);
    throw error;
  }
};

export const readDistinctLocationExports = async (
  paths: readonly string[],
  readerFor: (path: string) => LocationFileReader
): Promise<readonly LocationExport[]> => {
  const files = await Promise.all(paths.map((path) => readExport(path, readerFor(path))));
  return [...new Map(files.map((file) => [file.sha256, file])).values()];
};

export const readLocationExports = async (
  inputPath: string
): Promise<readonly LocationExport[]> => {
  const info = await stat(inputPath);
  const paths = info.isDirectory()
    ? (await readdir(inputPath, { withFileTypes: true }))
        .filter(
          (entry) =>
            entry.isFile() &&
            !entry.name.startsWith('.') &&
            readers.has(extname(entry.name).toLowerCase())
        )
        .map((entry) => join(inputPath, entry.name))
        .sort()
    : [inputPath];
  if (paths.length === 0) throw new Error(`Place a Location Log JSON or GPX file in ${inputPath}.`);
  return readDistinctLocationExports(paths, (path) => {
    const reader = readers.get(extname(path).toLowerCase());
    if (!reader) throw new Error(`${basename(path)}: select a Location Log JSON or GPX file.`);
    return reader;
  });
};
