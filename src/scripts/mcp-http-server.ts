import { startMcpHttpServer } from '../mcp/http-server';

const main = async (): Promise<void> => {
  try {
    const running = await startMcpHttpServer();
    const shutdown = (): void => {
      void running.close().then(() => {
        process.exit(0);
      });
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
};

void main();
