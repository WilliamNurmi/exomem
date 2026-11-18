import { McpServer } from '@modelcontextprotocol/server';

import { ExomemQueryServices } from '../../query';

import { ExomemMcpContext } from '../context';
import { capabilitiesInputSchema } from '../schemas';

import { describeCapabilitiesForContext } from './capabilities-payload';
import { registerExomemTool } from './register-tool';
import { renderCapabilitiesToolText } from './tool-text';

export const registerCapabilitiesTool = (
  server: McpServer,
  services: ExomemQueryServices,
  context: ExomemMcpContext,
): void => {
  registerExomemTool(server, context, {
    name: 'capabilities',
    description:
      'Exomem sources, record and relation keys, search defaults and limits (maxTopK, cursor paging). Same payload as about.',
    inputSchema: capabilitiesInputSchema,
    run: async (input) => {
      const result = describeCapabilitiesForContext(
        await services.capabilities(input),
        context,
      );

      return {
        payload: result,
        text: renderCapabilitiesToolText(result),
      };
    },
  });
};
