import { strict as assert } from 'node:assert';
import test from 'node:test';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';

import { createMcpServer } from '../mcp';

import { createMcpStubServices, STUB_ASSET_ID, STUB_PNG_BASE64, STUB_RECORD_ID } from './fixtures/mcp/mcp-stub-services';
import { assertToolContract } from './support/mcp-contract-assertions';

void test('mcp server registers all exomem tools and serves record resources', async () => {
  const server = createMcpServer(createMcpStubServices());
  const client = new Client(
    {
      name: 'mcp-smoke-test',
      version: '0.1.0',
    },
    {
      capabilities: {},
    },
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  try {
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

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
    await assertToolReturnsJson(client, 'search', { query: 'test' });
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
    const first = resource.contents[0];

    assert.equal(first.uri, `exomem://record/${STUB_RECORD_ID}?view=agent&version=current`);
    assert.equal(first.mimeType, 'text/markdown');
    assert.ok('text' in first);
    assert.equal(first.text, '# Stub Record\n\nbody');

    const templates = await client.listResourceTemplates();

    assert.deepEqual(
      templates.resourceTemplates.map((template) => template.uriTemplate).sort(),
      ['exomem://asset/{assetId}', 'exomem://record/{recordId}'],
    );

    const thumbnailUri = `exomem://asset/${STUB_ASSET_ID}?variant=thumbnail`;
    const asset = await client.readResource({ uri: thumbnailUri });
    const blob = asset.contents[0];

    assert.equal(blob.uri, thumbnailUri);
    assert.equal(blob.mimeType, 'image/jpeg');
    assert.ok('blob' in blob);
    assert.equal(blob.blob, STUB_PNG_BASE64);
    await assert.rejects(client.readResource({ uri: `exomem://asset/${STUB_RECORD_ID}` }), /No media asset with id/u);

    const withAssets = (await client.callTool({
      name: 'get',
      arguments: { target: { ref: { id: STUB_RECORD_ID } }, include: { assets: true } },
    })) as { readonly content: readonly { readonly type: string; readonly text?: string; readonly data?: string; readonly mimeType?: string }[] };

    assert.deepEqual(withAssets.content.map((block) => block.type), ['text', 'image']);
    assert.match(withAssets.content[0].text ?? '', /## Assets\n- image image\/png 68 bytes \(referenced_asset\): exomem:\/\/asset\/.*variant=original \| thumbnail: exomem:\/\/asset\/.*variant=thumbnail/u);
    assert.equal(withAssets.content[1].mimeType, 'image/jpeg');
    assert.equal(withAssets.content[1].data, STUB_PNG_BASE64);
  } finally {
    await Promise.all([client.close(), server.close()]);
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
