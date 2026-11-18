import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

import { DEMO_NOTICE } from '../mcp/context';
import { TOOL_CONTRACT_VERSION } from '../mcp/contract';
import { McpHttpConfig } from '../mcp/http-config';
import { createMcpHttpApp } from '../mcp/http-server';
import { EMPTY_REMOTE_EXPOSURE_POLICY } from '../query/exposure-policy';

import { createMcpStubServices, STUB_ASSET_ID, STUB_PNG_BASE64, STUB_RECORD_ID } from './fixtures/mcp/mcp-stub-services';
import { assertToolContract } from './support/mcp-contract-assertions';

const TOKEN = 'test-token-0123456789abcdefghijklmnopqrstuvwxyz';

interface RunningServer {
  readonly baseUrl: string;
  readonly logLines: readonly string[];
  readonly feedbackLogPath: string;
  readonly close: () => Promise<void>;
}

const startServer = async (overrides: Partial<McpHttpConfig> = {}): Promise<RunningServer> => {
  const directory = mkdtempSync(join(tmpdir(), 'exomem-mcp-http-'));
  const feedbackLogPath = join(directory, 'dogfooding-log.md');
  const logLines: string[] = [];
  const config: McpHttpConfig = {
    host: '127.0.0.1',
    port: 0,
    token: TOKEN,
    policyChannels: ['relay'],
    demo: false,
    exposurePolicyPath: join(directory, 'remote-exposure.json'),
    feedbackLogPath,
    ...overrides,
  };
  const app = createMcpHttpApp({
      services: createMcpStubServices(),
      config,
      readExposurePolicy: () => EMPTY_REMOTE_EXPOSURE_POLICY,
      serverVersion: '0.1.0-test',
      log: (line) => {
        logLines.push(line);
      },
  });
  const server: Server = createServer(app.handleRequest);

  await new Promise<void>((resolveListen) => {
    server.listen(0, '127.0.0.1', () => {
      resolveListen();
    });
  });

  const address = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    logLines,
    feedbackLogPath,
    close: async () => {
      await new Promise<void>((resolveClose) => {
        server.close(() => {
          resolveClose();
        });
      });
      await app.close();
      rmSync(directory, {
        recursive: true,
        force: true,
      });
    },
  };
};

const connectClient = async (
  baseUrl: string,
  headers: Record<string, string> = {},
): Promise<Client> => {
  const client = new Client({
    name: 'mcp-http-smoke-test',
    version: '0.1.0',
  });

  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          ...headers,
        },
      },
    }),
  );

  return client;
};

const initializeBody = JSON.stringify({
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: {
      name: 'raw',
      version: '0',
    },
  },
});

// fetch() drops a caller-supplied Host header, so DNS-rebinding checks use node:http.
const requestStatusWithHost = (baseUrl: string, host: string): Promise<number> =>
  new Promise((resolveStatus, rejectStatus) => {
    const url = new URL(`${baseUrl}/healthz`);
    const outgoing = httpRequest(
      {
        host: url.hostname,
        port: url.port,
        path: url.pathname,
        headers: {
          Host: host,
        },
      },
      (incoming) => {
        incoming.resume();
        resolveStatus(incoming.statusCode ?? 0);
      },
    );

    outgoing.on('error', rejectStatus);
    outgoing.end();
  });

const postJson = (
  baseUrl: string,
  body: string,
  headers: Record<string, string>,
): Promise<Response> =>
  fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers,
    },
    body,
  });

void test('mcp http server enforces bearer auth, methods, host and body limits', async () => {
  const running = await startServer();

  try {
    const unauthorized = await postJson(running.baseUrl, initializeBody, {});

    assert.equal(unauthorized.status, 401);
    assert.match(unauthorized.headers.get('www-authenticate') ?? '', /^Bearer/u);

    const wrongToken = await postJson(running.baseUrl, initializeBody, {
      Authorization: 'Bearer not-the-token',
    });

    assert.equal(wrongToken.status, 401);

    const oversizedBatch = await postJson(
      running.baseUrl,
      JSON.stringify(Array.from({ length: 11 }, (_, index) => ({ jsonrpc: '2.0', id: index, method: 'ping' }))),
      { Authorization: `Bearer ${TOKEN}` },
    );

    assert.equal(oversizedBatch.status, 400, 'batches beyond the link concurrency budget are refused');

    const getMcp = await fetch(`${running.baseUrl}/mcp`);

    assert.equal(getMcp.status, 405);
    assert.equal(getMcp.headers.get('allow'), 'POST');

    const deleteMcp = await fetch(`${running.baseUrl}/mcp`, {
      method: 'DELETE',
    });

    assert.equal(deleteMcp.status, 405);

    const health = await fetch(`${running.baseUrl}/healthz`);
    const healthBody = (await health.json()) as Record<string, unknown>;

    assert.equal(health.status, 200);
    assert.equal(healthBody.toolContractVersion, TOOL_CONTRACT_VERSION);
    assert.equal(healthBody.demo, false);

    const unknownPath = await fetch(`${running.baseUrl}/other`);

    assert.equal(unknownPath.status, 404);

    const oversized = await postJson(running.baseUrl, 'x'.repeat(300 * 1024), {
      Authorization: `Bearer ${TOKEN}`,
    });

    assert.equal(oversized.status, 413);

    const badJson = await postJson(running.baseUrl, '{not json', {
      Authorization: `Bearer ${TOKEN}`,
    });

    assert.equal(badJson.status, 400);

    const badChannel = await postJson(running.baseUrl, initializeBody, {
      Authorization: `Bearer ${TOKEN}`,
      'X-Exomem-Channel': 'someone-else',
    });

    assert.equal(badChannel.status, 400);

    assert.equal(await requestStatusWithHost(running.baseUrl, 'attacker.example'), 403);
    assert.equal(await requestStatusWithHost(running.baseUrl, 'localhost:7411'), 200);
  } finally {
    await running.close();
  }
});

void test('mcp http server serves the full tool contract to a streamable http client', async () => {
  const running = await startServer();
  const client = await connectClient(running.baseUrl);

  try {
    assert.match(client.getInstructions() ?? '', /personal-memory retrieval service/u);
    assert.ok((client.getInstructions() ?? '').includes(`Log file: ${running.feedbackLogPath}`));

    const tools = await client.listTools();

    assertToolContract(tools.tools);

    const capabilities = (await client.callTool({
      name: 'capabilities',
      arguments: {},
    })) as {
      readonly structuredContent?: {
        readonly feedback?: Record<string, unknown>;
      };
    };

    assert.equal(capabilities.structuredContent?.feedback?.dogfoodingLogPath, running.feedbackLogPath, 'direct callers learn the configured log');

    const search = (await client.callTool({
      name: 'search',
      arguments: {
        query: 'http smoke',
      },
    })) as {
      readonly content: readonly { readonly type: string; readonly text?: string }[];
      readonly structuredContent?: unknown;
    };

    assert.equal(search.content.length, 1);
    assert.ok(search.structuredContent !== undefined);

    const resource = await client.readResource({
      uri: `exomem://record/${STUB_RECORD_ID}?view=agent&version=current`,
    });

    assert.equal(resource.contents[0]?.uri, `exomem://record/${STUB_RECORD_ID}?view=agent&version=current`);

    const assetBlob = (await client.readResource({ uri: `exomem://asset/${STUB_ASSET_ID}?variant=original` })).contents[0];

    assert.equal(assetBlob.mimeType, 'image/png');
    assert.ok('blob' in assetBlob);
    assert.equal(assetBlob.blob, STUB_PNG_BASE64);

    const feedback = (await client.callTool({
      name: 'log_feedback',
      arguments: {
        kind: 'friction',
        area: 'search paging',
        finding: 'Cursor paging\nworked but was slow.',
      },
    })) as {
      readonly isError?: boolean;
    };

    assert.notEqual(feedback.isError, true);
    assert.match(
      readFileSync(running.feedbackLogPath, 'utf8'),
      /^- \d{4}-\d{2}-\d{2} \[friction\] search paging — Cursor paging worked but was slow\. \(via log_feedback, direct\)$/mu,
    );
    assert.ok(running.logLines.some((line) => line.includes('rpc=tools/call:search')));
    assert.ok(running.logLines.every((line) => !line.includes('http smoke')));
  } finally {
    await client.close();
    await running.close();
  }
});

void test('relay channel hides the local log path and applies the exposure scope', async () => {
  const running = await startServer();
  const client = await connectClient(running.baseUrl, {
    'X-Exomem-Channel': 'relay',
  });

  try {
    const instructions = client.getInstructions() ?? '';

    assert.match(instructions, /exomem\.io/u);
    assert.match(instructions, /log_feedback/u);
    assert.doesNotMatch(instructions, /dogfooding-log\.md/u);

    const capabilities = (await client.callTool({
      name: 'capabilities',
      arguments: {},
    })) as {
      readonly structuredContent?: {
        readonly feedback?: Record<string, unknown>;
        readonly access?: Record<string, unknown>;
      };
    };

    assert.equal(capabilities.structuredContent?.feedback?.dogfoodingLogPath, undefined);
    assert.deepEqual(capabilities.structuredContent?.access, {
      channel: 'relay',
      remoteExposurePolicy: 'applied',
    });
  } finally {
    await client.close();
    await running.close();
  }
});

void test('relay channel hides the local log path when the exposure policy is not applied', async () => {
  const running = await startServer({ policyChannels: [] });
  const client = await connectClient(running.baseUrl, {
    'X-Exomem-Channel': 'relay',
  });

  try {
    assert.doesNotMatch(client.getInstructions() ?? '', /dogfooding-log\.md/u);

    const capabilities = (await client.callTool({
      name: 'capabilities',
      arguments: {},
    })) as {
      readonly structuredContent?: {
        readonly feedback?: Record<string, unknown>;
        readonly access?: Record<string, unknown>;
      };
    };

    assert.equal(capabilities.structuredContent?.feedback?.dogfoodingLogPath, undefined);
    assert.deepEqual(capabilities.structuredContent?.access, {
      channel: 'relay',
      remoteExposurePolicy: 'not_applied',
    });
  } finally {
    await client.close();
    await running.close();
  }
});

void test('demo mode prefixes every tool result with the demo notice', async () => {
  const running = await startServer({
    demo: true,
  });
  const client = await connectClient(running.baseUrl, {
    'X-Exomem-Channel': 'relay',
  });

  try {
    const health = (await (await fetch(`${running.baseUrl}/healthz`)).json()) as Record<string, unknown>;

    assert.equal(health.demo, true);

    const about = (await client.callTool({
      name: 'about',
      arguments: {},
    })) as {
      readonly content: readonly { readonly type: string; readonly text?: string }[];
      readonly structuredContent?: {
        readonly service?: {
          readonly description?: string;
        };
      };
    };

    assert.equal(about.content[0]?.text, DEMO_NOTICE);
    assert.match(about.structuredContent?.service?.description ?? '', /^Demo workspace: synthetic sample memories/u);

    const search = (await client.callTool({
      name: 'search',
      arguments: {
        query: 'demo',
      },
    })) as {
      readonly content: readonly { readonly type: string; readonly text?: string }[];
    };

    assert.equal(search.content[0]?.text, DEMO_NOTICE);
    assert.equal(search.content.length, 2);

    const resource = await client.readResource({
      uri: `exomem://record/${STUB_RECORD_ID}?view=agent&version=current`,
    });

    const resourceText = (resource.contents[0] as { readonly text?: string } | undefined)?.text ?? '';

    assert.match(resourceText, /^Demo workspace: synthetic sample memories/u, 'record resources carry the notice too');
  } finally {
    await client.close();
    await running.close();
  }
});
