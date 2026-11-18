import { startMcpStdioServer } from '../mcp';

const main = async (): Promise<void> => {
  try {
    await startMcpStdioServer();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
};

void main();
