import { McpServer, ResourceTemplate } from '@modelcontextprotocol/server';

import { ExomemQueryServices, parseAssetResourceUri } from '../../query';
import { ExomemMcpContext } from '../context';

export const ASSET_RESOURCE_TEMPLATE = 'exomem://asset/{assetId}';

// Bytes of a media asset (image, audio) linked to a record, as a base64 blob.
// `?variant=thumbnail` returns a JPEG bounded to 512 px for images; the default
// `original` is refused above MAX_ASSET_READ_BYTES so it always fits the link.
export const registerAssetResource = (
  server: McpServer,
  services: ExomemQueryServices,
  _context: ExomemMcpContext,
): void => {
  server.registerResource(
    'exomem-asset',
    new ResourceTemplate(ASSET_RESOURCE_TEMPLATE, {
      list: undefined,
    }),
    {
      title: 'Exomem Asset',
      description:
        'Bytes of a media asset listed under related.assets by get. Append ?variant=thumbnail for a small JPEG of an image; the original is served up to 3 MB.',
    },
    async (uri) => {
      const parsed = parseAssetResourceUri(uri.toString());
      const result = await services.readAsset({
        assetId: parsed.assetId,
        variant: parsed.variant,
      });

      return {
        contents: [
          {
            uri: uri.toString(),
            mimeType: result.mimeType,
            blob: result.bytes.toString('base64'),
          },
        ],
      };
    },
  );
};
