import { appleMusicIngestor } from '../ingestion/apple-music/ingester';
import { runVectorizedExportCli } from './vectorized-export-cli';

void runVectorizedExportCli('apple-music', appleMusicIngestor).catch((error: unknown) => {
  process.stderr.write(String(error) + '\n');
  process.exitCode = 1;
});
