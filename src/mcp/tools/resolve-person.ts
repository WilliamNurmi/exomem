import { McpServer } from '@modelcontextprotocol/server';

import { ExomemQueryServices } from '../../query';

import { ExomemMcpContext } from '../context';
import { resolvePersonInputSchema } from '../schemas';

import { registerExomemTool } from './register-tool';
import { renderResolvePersonToolText } from './tool-text';

export const registerResolvePersonTool = (
  server: McpServer,
  services: ExomemQueryServices,
  context: ExomemMcpContext,
): void => {
  registerExomemTool(server, context, {
    name: 'resolve_person',
    description:
      "Resolve name/alias -> personId + identityIds for people filters in search/list_records | Supports query, optional sourceKey constraint, limit | Example: resolve_person({ query: 'Foo Bar', sourceKey: 'facebook_messenger', limit: 5 }).",
    inputSchema: resolvePersonInputSchema,
    run: async (input) => {
      const result = await services.resolvePerson(input);

      return {
        payload: result,
        text: renderResolvePersonToolText(result),
      };
    },
  });
};
