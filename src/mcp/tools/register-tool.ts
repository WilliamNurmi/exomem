import { McpServer, StandardSchemaWithJSON, ToolCallback } from '@modelcontextprotocol/server';
import { z } from 'zod';

import { DEMO_NOTICE, ExomemMcpContext } from '../context';
import { buildToolSecuritySchemes, ExomemToolName, getToolContractEntry } from '../contract';

import { createToolErrorResult, createToolSuccessResult, ToolImage } from './tool-response';

export interface ExomemToolRunResult {
  readonly payload: unknown;
  readonly text: string;
  readonly images?: readonly ToolImage[];
}

export interface ExomemToolDefinition<Schema extends z.ZodType> {
  readonly name: ExomemToolName;
  readonly description: string;
  readonly inputSchema: Schema;
  readonly run: (input: z.infer<Schema>) => Promise<ExomemToolRunResult>;
}

// Registers one tool with its contract title/annotations, strict input parsing,
// uniform error results and the demo notice when the context asks for it.
export const registerExomemTool = <Schema extends z.ZodType>(
  server: McpServer,
  context: ExomemMcpContext,
  definition: ExomemToolDefinition<Schema>,
): void => {
  const contract = getToolContractEntry(definition.name);
  const notice = context.demo ? DEMO_NOTICE : undefined;

  // Zod 4.2+ schemas implement Standard Schema with JSON Schema output, which is
  // what the SDK converts for tools/list.
  const inputSchema: StandardSchemaWithJSON = definition.inputSchema;
  const callback: ToolCallback<StandardSchemaWithJSON> = async (args) => {
    try {
      const parsed = definition.inputSchema.parse(args);
      const result = await definition.run(parsed);

      return createToolSuccessResult(result.payload, {
        text: result.text,
        notice,
        images: result.images,
      });
    } catch (error) {
      return createToolErrorResult(error, {
        notice,
      });
    }
  };

  server.registerTool(
    definition.name,
    {
      title: contract.title,
      description: definition.description,
      inputSchema,
      annotations: contract.annotations,
      _meta: { securitySchemes: buildToolSecuritySchemes(contract) },
    },
    callback,
  );
};
