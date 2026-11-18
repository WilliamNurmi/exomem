import { McpServer } from '@modelcontextprotocol/server';

import { ExomemQueryServices } from '../../query';

import { ExomemMcpContext } from '../context';
import { listRecordsInputSchema } from '../schemas';

import { registerExomemTool } from './register-tool';
import { renderListRecordsToolText } from './tool-text';

export const registerListRecordsTool = (
  server: McpServer,
  services: ExomemQueryServices,
  context: ExomemMcpContext,
): void => {
  registerExomemTool(server, context, {
    name: 'list_records',
    description:
      "List records via structured filter + sort | Use for timeline/thread browsing, then open with get({target:{ref}}) | Supports filter, sort (occurredAt/startAt), limit/cursor, includeSnippets, textView | Example: list_records({ filter: { sourceKeys: ['facebook_messenger'], collectionIds: ['<collection-id-from-list_collections>'], occurredAt: { gte: '2025-06-01T00:00:00Z', lte: '2025-08-31T23:59:59Z' } }, sort: 'occurredAt_asc', includeSnippets: true }).",
    inputSchema: listRecordsInputSchema,
    run: async (input) => {
      const result = await services.listRecords(input);

      return {
        payload: result,
        text: renderListRecordsToolText(result),
      };
    },
  });
};
