import { PrismaClient } from '@prisma/client';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { mkdir } from 'node:fs/promises';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';

import { parseCliArgs, readStringArg } from '../ingestion/core/cli';
import { createMcpServer } from '../mcp';
import { createExomemQueryServices, GetRequest, SearchRequest } from '../query';

interface PayloadMeasurement {
  readonly chars: number;
  readonly bytes: number;
  readonly approxTokens: number;
}

interface ToolMeasurement {
  readonly contentText: PayloadMeasurement;
  readonly structuredContent: PayloadMeasurement;
  readonly combinedWireBytes: number;
}

const DEFAULT_SEARCH_REQUEST: SearchRequest = {
  query: 'AI predictions',
  topK: 100,
  textView: 'rendered',
};
const DEFAULT_OUTPUT_PATH = resolve(
  process.cwd(),
  'local/payload-measurements/latest.json',
);

const main = async (): Promise<void> => {
  const args = parseCliArgs(process.argv.slice(2));

  if (args.has('help')) {
    process.stdout.write(
      [
        'Usage: pnpm ts:run src/scripts/measure-query-payloads.ts [options]',
        '  --search-json=<json>       SearchRequest JSON (default topK=100 baseline)',
        '  --get-json=<json>          GetRequest JSON',
        '  --repro-md=<path>          Parse first JSON code block as get request when --get-json is omitted',
        '  --output-path=<path>       Output JSON path (default local/payload-measurements/latest.json)',
      ].join('\n') + '\n',
    );
    return;
  }

  const searchRequest = parseJsonArg<SearchRequest>(
    readStringArg(args, 'search-json'),
    DEFAULT_SEARCH_REQUEST,
  ) ?? DEFAULT_SEARCH_REQUEST;
  const getRequest = await resolveOptionalGetRequest({
    explicitJson: readStringArg(args, 'get-json'),
    reproPath: readStringArg(args, 'repro-md'),
  });
  const outputPath = readStringArg(args, 'output-path') ?? DEFAULT_OUTPUT_PATH;
  const prisma = new PrismaClient();

  try {
    const services = createExomemQueryServices({
      prisma,
      serverVersion: '0.1.0',
    });

    const searchServiceResponse = await services.search(searchRequest);
    const getServiceResponse =
      getRequest === undefined ? undefined : await services.get(getRequest);
    const searchServiceJson = JSON.stringify(searchServiceResponse);
    const getServiceJson =
      getServiceResponse === undefined
        ? undefined
        : JSON.stringify(getServiceResponse);

    const server = createMcpServer(services);
    const client = new Client(
      {
        name: 'payload-measurement-client',
        version: '0.1.0',
      },
      {
        capabilities: {},
      },
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    const searchToolResult = (await client.callTool({
      name: 'search',
      arguments: searchRequest as unknown as Record<string, unknown>,
    })) as {
      readonly content: readonly { readonly text?: string }[];
      readonly structuredContent?: unknown;
    };
    const getToolResult =
      getRequest === undefined
        ? undefined
        : ((await client.callTool({
            name: 'get',
            arguments: getRequest as unknown as Record<string, unknown>,
          })) as {
            readonly content: readonly { readonly text?: string }[];
            readonly structuredContent?: unknown;
          });

    await Promise.all([client.close(), server.close()]);

    const report = {
      createdAt: new Date().toISOString(),
      requests: {
        search: searchRequest,
        get: getRequest,
      },
      service: {
        search: measureSerialized(searchServiceJson),
        get:
          getServiceJson === undefined ? undefined : measureSerialized(getServiceJson),
      },
      mcp: {
        search: measureToolResult(searchToolResult),
        get: getToolResult === undefined ? undefined : measureToolResult(getToolResult),
      },
    };

    await mkdir(dirname(outputPath), { recursive: true });
    await writeFile(outputPath, JSON.stringify(report, null, 2), 'utf8');

    process.stdout.write(
      [
        `wrote=${outputPath}`,
        `service.search.bytes=${report.service.search.bytes}`,
        `mcp.search.wire.bytes=${report.mcp.search.combinedWireBytes}`,
        getRequest === undefined || report.service.get === undefined
          ? undefined
          : `service.get.bytes=${report.service.get.bytes}`,
        getRequest === undefined || report.mcp.get === undefined
          ? undefined
          : `mcp.get.wire.bytes=${report.mcp.get.combinedWireBytes}`,
      ]
        .filter((line): line is string => line !== undefined)
        .join(' ') + '\n',
    );
  } finally {
    await prisma.$disconnect();
  }
};

const resolveOptionalGetRequest = async (input: {
  readonly explicitJson: string | undefined;
  readonly reproPath: string | undefined;
}): Promise<GetRequest | undefined> => {
  if (input.explicitJson !== undefined) {
    return parseJsonArg<GetRequest>(input.explicitJson, undefined);
  }

  if (input.reproPath === undefined) {
    return undefined;
  }

  const contents = await readFile(resolve(process.cwd(), input.reproPath), 'utf8');
  const blockMatch = contents.match(/```json\s*([\s\S]*?)```/u);

  if (blockMatch === null) {
    throw new Error(`Could not find a JSON code block in "${input.reproPath}".`);
  }

  return JSON.parse(blockMatch[1]) as GetRequest;
};

const parseJsonArg = <T>(
  value: string | undefined,
  fallback: T | undefined,
): T | undefined => {
  if (value === undefined) {
    return fallback;
  }

  return JSON.parse(value) as T;
};

const measureToolResult = (result: {
  readonly content: readonly {
    readonly text?: string;
  }[];
  readonly structuredContent?: unknown;
}): ToolMeasurement => {
  const contentText = result.content[0]?.text ?? '';
  const structuredJson = JSON.stringify(result.structuredContent ?? {});
  const contentMeasurement = measureSerialized(contentText);
  const structuredMeasurement = measureSerialized(structuredJson);

  return {
    contentText: contentMeasurement,
    structuredContent: structuredMeasurement,
    combinedWireBytes: contentMeasurement.bytes + structuredMeasurement.bytes,
  };
};

const measureSerialized = (value: string): PayloadMeasurement => ({
  chars: value.length,
  bytes: Buffer.byteLength(value, 'utf8'),
  approxTokens: Math.ceil(value.length / 4),
});

void main();
