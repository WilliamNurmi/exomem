import { McpServer } from '@modelcontextprotocol/server';

import { ExomemQueryServices } from '../../query';

import { ExomemMcpContext } from '../context';
import { expandInputSchema } from '../schemas';

import { registerExomemTool } from './register-tool';
import { renderExpandToolText } from './tool-text';

export const registerExpandTool = (
  server: McpServer,
  services: ExomemQueryServices,
  context: ExomemMcpContext,
): void => {
  registerExomemTool(server, context, {
    name: 'expand',
    description:
      "Expand record neighborhood: outline + temporal + links/backlinks | Supports outline depths/siblings, hops, temporalContext before/after, links incoming/outgoing limits + relationTypeKeys, include{recordSnippets,edgeMetadata} | Example: expand({ ref: { id: '<record-id-from-get>' }, temporalContext: { withinCollection: true, before: 10, after: 10 }, links: { incoming: { limit: 20 }, outgoing: { limit: 20 }, hops: 1 } }).",
    inputSchema: expandInputSchema,
    run: async (input) => {
      const result = await services.expand(input);

      return {
        payload: result,
        text: renderExpandToolText(result),
      };
    },
  });
};
