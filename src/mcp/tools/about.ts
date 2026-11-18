import { McpServer } from '@modelcontextprotocol/server';

import { ExomemQueryServices } from '../../query';

import { ExomemMcpContext } from '../context';
import { capabilitiesInputSchema } from '../schemas';

import { describeCapabilitiesForContext } from './capabilities-payload';
import { registerExomemTool } from './register-tool';
import { renderCapabilitiesToolText } from './tool-text';

export const registerAboutTool = (
  server: McpServer,
  services: ExomemQueryServices,
  context: ExomemMcpContext,
): void => {
  registerExomemTool(server, context, {
    name: 'about',
    description:
      'Overview of the user\'s Exomem memory archive: sources, keys, defaults and limits. Same payload as capabilities.',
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
