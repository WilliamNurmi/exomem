import { spotifyIngestor } from '../ingestion/spotify/ingester';
import { runVectorizedExportCli } from './vectorized-export-cli';

void runVectorizedExportCli('spotify', spotifyIngestor).catch((error: unknown) => {
  process.stderr.write(String(error) + '\n');
  process.exitCode = 1;
});
