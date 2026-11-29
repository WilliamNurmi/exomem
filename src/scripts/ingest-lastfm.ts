import { lastfmIngestor } from '../ingestion/lastfm/ingester';
import { runVectorizedExportCli } from './vectorized-export-cli';

void runVectorizedExportCli('lastfm', lastfmIngestor).catch((error: unknown) => {
  process.stderr.write(String(error) + '\n');
  process.exitCode = 1;
});
