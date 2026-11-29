import { basename } from 'node:path';

import { getSourceDefinition } from '../../sources/registry';
import { resolveExportFiles } from '../chat-exports/files';
import { readDistinctLocationExports } from '../location/files';
import { createLocationIngestor } from '../location/ingester';
import { readGoogleMapsJson } from './history';

const readGoogleMapsExports = async (inputPath: string) => {
  const filenames = getSourceDefinition('google_maps').presence.fileNamePattern;
  const paths = await resolveExportFiles(
    inputPath,
    (path) => filenames.test(basename(path)),
    'select a Timeline JSON file or the extracted Takeout location history directory'
  );
  return readDistinctLocationExports(paths, () => ({
    mimeType: 'application/json',
    parse: readGoogleMapsJson,
  }));
};

export const googleMapsIngestor = createLocationIngestor(
  'google_maps',
  readGoogleMapsExports,
  'Timeline point'
);
