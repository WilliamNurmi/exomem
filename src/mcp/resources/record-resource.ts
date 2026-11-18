import { McpServer, ResourceTemplate } from '@modelcontextprotocol/server';

import { ExomemQueryServices, parseRecordResourceUri } from '../../query';
import { DEMO_NOTICE, ExomemMcpContext } from '../context';

export const registerRecordResource = (
  server: McpServer,
  services: ExomemQueryServices,
  context: ExomemMcpContext,
): void => {
  server.registerResource(
    'exomem-record',
    new ResourceTemplate('exomem://record/{recordId}', {
      list: undefined,
    }),
    {
      title: 'Exomem Record',
      description: 'Readable record resource for exomem://record URIs.',
    },
    async (uri) => {
      const parsed = parseRecordResourceUri(uri.toString());
      const result = await services.get({
        target: {
          ref: {
            id: parsed.recordId,
          },
        },
        version: parsed.version,
        textView: parsed.view,
        format: 'markdown',
      });

      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: 'text/markdown',
            text: context.demo ? `${DEMO_NOTICE}\n\n${result.text ?? ''}` : (result.text ?? ''),
          },
        ],
      };
    },
  );
};
