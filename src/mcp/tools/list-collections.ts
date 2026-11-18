import { McpServer } from '@modelcontextprotocol/server';

import { ExomemQueryServices } from '../../query';

import { ExomemMcpContext } from '../context';
import { listCollectionsInputSchema } from '../schemas';

import { registerExomemTool } from './register-tool';
import { renderListCollectionsToolText } from './tool-text';

export const registerListCollectionsTool = (
  server: McpServer,
  services: ExomemQueryServices,
  context: ExomemMcpContext,
): void => {
  registerExomemTool(server, context, {
    name: 'list_collections',
    description:
      "Find thread/note collections by query+filters -> collectionIds for scoping search/list_records | Supports filter{sourceKeys,collectionTypeKeys,personId}, limit, cursor | Example: list_collections({ query: 'Foo Bar travel plans', filter: { sourceKeys: ['facebook_messenger'] }, limit: 20 }).",
    inputSchema: listCollectionsInputSchema,
    run: async (input) => {
      const result = await services.listCollections(input);

      return {
        payload: result,
        text: renderListCollectionsToolText(result),
      };
    },
  });
};
