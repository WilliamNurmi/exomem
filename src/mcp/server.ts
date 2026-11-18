import { PrismaClient } from '@prisma/client';
import { readFileSync } from 'fs';
import { resolve } from 'path';

import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { McpServer } from '@modelcontextprotocol/server';

import { createExomemQueryServices, ExomemQueryServices } from '../query';

import { DIRECT_MCP_CONTEXT, ExomemMcpContext } from './context';
import { buildServerInstructions } from './instructions';

import { registerAssetResource } from './resources/asset-resource';
import { registerRecordResource } from './resources/record-resource';
import { registerAboutTool } from './tools/about';
import { registerCapabilitiesTool } from './tools/capabilities';
import { registerExpandTool } from './tools/expand';
import { registerGetTool } from './tools/get';
import { registerListCollectionsTool } from './tools/list-collections';
import { registerListRecordsTool } from './tools/list-records';
import { registerLogFeedbackTool } from './tools/log-feedback';
import { registerResolvePersonTool } from './tools/resolve-person';
import { registerSearchTool } from './tools/search';

export const createMcpServer = (
  services: ExomemQueryServices,
  context: ExomemMcpContext = DIRECT_MCP_CONTEXT,
): McpServer => {
  const server = new McpServer(
    {
      name: 'exomem',
      version: readPackageVersion(),
    },
    {
      instructions: buildServerInstructions(context),
    },
  );

  registerAboutTool(server, services, context);
  registerCapabilitiesTool(server, services, context);
  registerSearchTool(server, services, context);
  registerGetTool(server, services, context);
  registerExpandTool(server, services, context);
  registerListCollectionsTool(server, services, context);
  registerListRecordsTool(server, services, context);
  registerResolvePersonTool(server, services, context);
  registerLogFeedbackTool(server, context, {
    logPath: context.feedbackLogPath,
  });
  registerRecordResource(server, services, context);
  registerAssetResource(server, services, context);

  return server;
};

export const startMcpStdioServer = async (): Promise<void> => {
  const prisma = new PrismaClient();
  await prisma.$connect();

  const services = createExomemQueryServices({
    prisma,
    serverVersion: readPackageVersion(),
  });
  const server = createMcpServer(services);
  const transport = new StdioServerTransport();

  const close = async (): Promise<void> => {
    await server.close();
    await prisma.$disconnect();
  };

  process.on('SIGINT', () => {
    void close().then(() => {
      process.exit(0);
    });
  });
  process.on('SIGTERM', () => {
    void close().then(() => {
      process.exit(0);
    });
  });

  await server.connect(transport);
  process.stderr.write('[exomem-mcp] stdio server ready\n');
};

export const readPackageVersion = (): string => {
  const packageJson = JSON.parse(
    readFileSync(resolve(__dirname, '../../package.json'), 'utf8'),
  ) as {
    readonly version?: string;
  };

  return packageJson.version ?? '0.0.0';
};
