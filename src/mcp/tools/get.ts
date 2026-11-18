import { McpServer } from '@modelcontextprotocol/server';

import { ExomemQueryServices, GetResponse, RecordAssetSummary } from '../../query';

import { ExomemMcpContext } from '../context';
import { getInputSchema } from '../schemas';

import { registerExomemTool } from './register-tool';
import { ToolImage } from './tool-response';
import { renderGetToolText } from './tool-text';

// Thumbnails of the first image assets ride along as image content when the
// host asked for include.assets; the URIs in the payload cover the rest.
export const GET_IMAGE_BLOCK_LIMIT = 4;

export const registerGetTool = (
  server: McpServer,
  services: ExomemQueryServices,
  context: ExomemMcpContext,
): void => {
  registerExomemTool(server, context, {
    name: 'get',
    description:
      'Open a record or passageRef for readable context. Use sectionCursor/maxChars paging for long reads; textChunkId mode is debug-only with includeInternals.',
    inputSchema: getInputSchema,
    run: async (input) => {
      const result = await services.get(input);
      const thumbnails = await readThumbnails(services, result);

      return {
        payload: result,
        text: renderGetToolText(result, thumbnails.unavailable),
        images: thumbnails.images,
      };
    },
  });
};

interface ThumbnailBatch {
  readonly images: readonly ToolImage[];
  readonly unavailable: readonly UnavailableThumbnail[];
}

interface UnavailableThumbnail {
  readonly asset: RecordAssetSummary;
  readonly reason: string;
}

type ThumbnailAttempt = { readonly kind: 'image'; readonly image: ToolImage } | { readonly kind: 'unavailable'; readonly entry: UnavailableThumbnail };

const readThumbnails = async (services: ExomemQueryServices, result: GetResponse): Promise<ThumbnailBatch> => {
  const imageAssets = (result.related?.assets ?? []).filter((asset) => asset.thumbnailUri !== undefined).slice(0, GET_IMAGE_BLOCK_LIMIT);
  const attempts = await Promise.all(imageAssets.map((asset) => readThumbnail(services, asset)));

  return {
    images: attempts.flatMap((attempt) => (attempt.kind === 'image' ? [attempt.image] : [])),
    unavailable: attempts.flatMap((attempt) => (attempt.kind === 'unavailable' ? [attempt.entry] : [])),
  };
};

const readThumbnail = async (services: ExomemQueryServices, asset: RecordAssetSummary): Promise<ThumbnailAttempt> => {
  try {
    const read = await services.readAsset({ assetId: asset.id, variant: 'thumbnail' });

    return { kind: 'image', image: { data: read.bytes.toString('base64'), mimeType: read.mimeType } };
  } catch (error) {
    return { kind: 'unavailable', entry: { asset, reason: error instanceof Error ? error.message : String(error) } };
  }
};
