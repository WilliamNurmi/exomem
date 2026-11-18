import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import test from 'node:test';

import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { Client } from '@modelcontextprotocol/client';

import { STUB_RECORD_ID } from './fixtures/mcp/mcp-stub-services';
import { assertToolContract } from './support/mcp-contract-assertions';

void test('mcp stdio server handles all tools and resource reads over spawned transport', async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [resolve(process.cwd(), 'dist/tests/fixtures/mcp/stdio-stub-server.js')],
    cwd: process.cwd(),
    env: toStringEnvironment(process.env),
    stderr: 'pipe',
  });
  const stderrChunks: string[] = [];
  const stderrStream = transport.stderr;

  if (stderrStream !== null) {
    stderrStream.on('data', (value: string | Buffer) => {
      stderrChunks.push(value.toString());
    });
  }

  const client = new Client(
    {
      name: 'mcp-stdio-smoke-test',
      version: '0.1.0',
    },
    {
      capabilities: {},
    },
  );

  try {
    await client.connect(transport);

    assert.match(
      client.getInstructions() ?? '',
      /personal-memory retrieval service/u,
    );

    const tools = await client.listTools();
    const toolNames = tools.tools
      .map((tool: { readonly name: string }) => tool.name)
      .sort();

    assert.deepEqual(toolNames, [
      'about',
      'capabilities',
      'expand',
      'get',
      'list_collections',
      'list_records',
      'log_feedback',
      'resolve_person',
      'search',
    ]);
    assertToolContract(tools.tools);

    const capabilitiesResult = await callToolJson(client, 'capabilities', {});
    const aboutResult = await callToolJson(client, 'about', {});

    assert.deepEqual(aboutResult, capabilitiesResult);
    await assertToolReturnsJson(client, 'search', { query: 'stdio smoke' });
    await assertToolReturnsJson(client, 'get', {
      target: {
        ref: {
          id: STUB_RECORD_ID,
        },
      },
    });
    await assertToolReturnsJson(client, 'expand', {
      ref: {
        id: STUB_RECORD_ID,
      },
    });
    await assertToolReturnsJson(client, 'list_collections', {});
    await assertToolReturnsJson(client, 'list_records', {});
    await assertToolReturnsJson(client, 'resolve_person', { query: 'Alice' });

    const resource = await client.readResource({
      uri: `exomem://record/${STUB_RECORD_ID}?view=agent&version=current`,
    });

    assert.equal(resource.contents[0]?.uri, `exomem://record/${STUB_RECORD_ID}?view=agent&version=current`);

    // If stdout contains non-protocol noise, stdio framing/parsing fails before this point.
    const stderrText = stderrChunks.join('');

    assert.doesNotMatch(stderrText, /Unexpected token|JSON-RPC parse|Content-Length:/u);
  } finally {
    await client.close();
  }
});

const assertToolReturnsJson = async (
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<void> => {
  await callToolJson(client, name, args);
};

const callToolJson = async (
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> => {
  const result = (await client.callTool({
    name,
    arguments: args,
  })) as {
    readonly structuredContent?: unknown;
    readonly content: readonly {
      readonly type: string;
      readonly text?: string;
    }[];
  };
  const first = result.content[0];

  assert.equal(first.type, 'text');
  if (typeof first.text !== 'string') {
    throw new Error(`Tool "${name}" did not return text content.`);
  }
  const parsed = result.structuredContent;

  if (parsed === undefined) {
    throw new Error(`Tool "${name}" did not return structuredContent.`);
  }

  return parsed;
};

const toStringEnvironment = (
  input: NodeJS.ProcessEnv,
): Record<string, string> =>
  Object.entries(input).reduce<Record<string, string>>(
    (accumulator, entry) =>
      entry[1] === undefined
        ? accumulator
        : {
            ...accumulator,
            [entry[0]]: entry[1],
          },
    {},
  );
