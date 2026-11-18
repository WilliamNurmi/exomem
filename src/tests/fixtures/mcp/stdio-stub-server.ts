import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

import { createMcpServer } from '../../../mcp';

import { createMcpStubServices } from './mcp-stub-services';

const main = async (): Promise<void> => {
  const server = createMcpServer(createMcpStubServices());
  const transport = new StdioServerTransport();

  await server.connect(transport);
};

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
