import { strict as assert } from 'node:assert';

import { buildToolSecuritySchemes, EXOMEM_TOOL_CONTRACT } from '../../mcp/contract';

interface ListedTool {
  readonly name: string;
  readonly title?: string;
  readonly annotations?: {
    readonly readOnlyHint?: boolean;
    readonly destructiveHint?: boolean;
    readonly idempotentHint?: boolean;
    readonly openWorldHint?: boolean;
  };
  readonly _meta?: Readonly<Record<string, unknown>>;
}

// Every listed tool must carry the contract's title, all four hints (both
// directories require them) and its securitySchemes (ChatGPT mixed auth).
export const assertToolContract = (tools: readonly ListedTool[]): void => {
  assert.deepEqual(
    tools.map((tool) => tool.name).sort(),
    EXOMEM_TOOL_CONTRACT.map((entry) => entry.name).sort(),
  );

  EXOMEM_TOOL_CONTRACT.forEach((entry) => {
    const tool = tools.find((candidate) => candidate.name === entry.name);

    assert.ok(tool !== undefined, `tool ${entry.name} is listed`);
    assert.equal(tool.title, entry.title, `${entry.name} title`);

    const annotations = tool.annotations ?? {};

    assert.equal(annotations.readOnlyHint, entry.annotations.readOnlyHint, `${entry.name} readOnlyHint`);
    assert.equal(annotations.destructiveHint, entry.annotations.destructiveHint, `${entry.name} destructiveHint`);
    assert.equal(annotations.idempotentHint, entry.annotations.idempotentHint, `${entry.name} idempotentHint`);
    assert.equal(annotations.openWorldHint, entry.annotations.openWorldHint, `${entry.name} openWorldHint`);
    assert.deepEqual(tool._meta?.securitySchemes, buildToolSecuritySchemes(entry), `${entry.name} securitySchemes`);
  });
};
