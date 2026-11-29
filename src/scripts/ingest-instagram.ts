import { instagramIngestor } from '../ingestion/instagram/ingester';
import { runVectorizedExportCli } from './vectorized-export-cli';

void runVectorizedExportCli('instagram', instagramIngestor).catch((error: unknown) => {
  process.stderr.write(String(error) + '\n');
  process.exitCode = 1;
});
