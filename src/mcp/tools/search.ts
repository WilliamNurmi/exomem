import { McpServer } from '@modelcontextprotocol/server';

import { ExomemQueryServices } from '../../query';

import { ExomemMcpContext } from '../context';
import { searchInputSchema } from '../schemas';

import { registerExomemTool } from './register-tool';
import { renderSearchToolText } from './tool-text';

export const registerSearchTool = (
  server: McpServer,
  services: ExomemQueryServices,
  context: ExomemMcpContext,
): void => {
  registerExomemTool(server, context, {
    name: 'search',
    description:
      'Search the user\'s messages, notes and voice memos by meaning for past decisions, recommendations and ideas. Use when a task draws on what the user said, wrote, decided or was told. Set queryInstruction as "Retrieve target from space" plus context only if useful; use filters for source, person or date. Returns passageRefs; open refs with get.',
    inputSchema: searchInputSchema,
    run: async (input) => {
      const result = await services.search(input);

      return {
        payload: result,
        text: renderSearchToolText(result),
      };
    },
  });
};
