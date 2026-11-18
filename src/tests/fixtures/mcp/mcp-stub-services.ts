import { ExomemQueryServices } from '../../../query';
import { QUERY_INSTRUCTION_GUIDE } from '../../../query/query-instruction-guidance';
import { SEARCH_SCORING_GUIDE } from '../../../query/score-semantics';

export const STUB_RECORD_ID = '11111111-1111-4111-8111-111111111111';
export const STUB_ASSET_ID = '66666666-6666-4666-8666-666666666666';
// A 1x1 white PNG; the stub serves it for every variant.
export const STUB_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

export const createMcpStubServices = (): ExomemQueryServices => ({
  capabilities: () =>
    Promise.resolve({
      service: {
        name: 'exomem',
        description:
          'Exomem personal-memory retrieval across normalized messages, notes, and linked records',
        aliasNote:
          'about and capabilities are the same tool and return identical payloads',
      },
      serverVersion: '0.1.0-test',
      schemaVersion: '1',
      features: {
        semanticSearch: true,
        lexicalSearch: false,
        hybridSearch: false,
        rerank: false,
        locationSearch: false,
        resources: true,
      },
      sources: [
        {
          sourceKey: 'roam',
          name: 'Roam',
          categoryKey: 'notes',
        },
      ],
      recordTypeKeys: ['note_page'],
      relationTypeKeys: ['outline_parent'],
      defaults: {
        search: {
          mode: 'semantic',
          topK: 20,
          maxTopK: 100,
          queryInstruction:
            'Given a personal memory search query, retrieve relevant passages from messages and notes that answer the query',
          queryInstructionGuide: QUERY_INSTRUCTION_GUIDE,
          scoring: SEARCH_SCORING_GUIDE,
          pagingHint: 'Prefer cursor paging.',
        },
        get: {
          textView: 'agent',
          format: 'markdown',
          maxChars: 20_000,
        },
      },
      feedback: {
        tool: 'log_feedback',
        dogfoodingLogPath: '/stub/docs/dogfooding-log.md',
        note: 'Append findings to the dogfooding log.',
      },
      access: {
        channel: 'direct',
        remoteExposurePolicy: 'not_applied',
      },
    }),
  search: () =>
    Promise.resolve({
      hits: [
        {
          hitType: 'record',
          score: {
            semantic: 0.9,
          },
          record: {
            id: STUB_RECORD_ID,
            sourceKey: 'roam',
            recordTypeKey: 'note_page',
            modality: 'TEXT',
          },
          version: {
            id: '33333333-3333-4333-8333-333333333333',
            version: 1,
          },
          passages: [
            {
              passageRef: 'passage_ref_v1_stub',
              text: 'stub passage',
              anchorRank: 1,
              score: {
                semantic: 0.9,
              },
            },
          ],
          internals: {
            selectedChunkTypes: ['page_rendered_section'],
          },
          resources: {
            recordMarkdownUri: `exomem://record/${STUB_RECORD_ID}?view=agent&version=current`,
          },
        },
      ],
    }),
  get: (request) =>
    Promise.resolve({
      record: {
        id: STUB_RECORD_ID,
        sourceKey: 'roam',
        recordTypeKey: 'note_page',
        modality: 'TEXT',
      },
      version: {
        id: '33333333-3333-4333-8333-333333333333',
        version: 1,
      },
      text: '# Stub Record\n\nbody',
      related: request.include?.assets
        ? {
            assets: [
              {
                id: STUB_ASSET_ID,
                modality: 'IMAGE',
                roleKey: 'referenced_asset',
                mimeType: 'image/png',
                fileSizeBytes: 68,
                uri: `exomem://asset/${STUB_ASSET_ID}?variant=original`,
                thumbnailUri: `exomem://asset/${STUB_ASSET_ID}?variant=thumbnail`,
              },
            ],
          }
        : undefined,
      resources: {
        recordMarkdownUri: `exomem://record/${STUB_RECORD_ID}?view=agent&version=current`,
      },
    }),
  expand: () =>
    Promise.resolve({
      focus: {
        record: {
          id: STUB_RECORD_ID,
          sourceKey: 'roam',
          recordTypeKey: 'note_page',
          modality: 'TEXT',
        },
      },
    }),
  listCollections: () =>
    Promise.resolve({
      collections: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          sourceKey: 'roam',
          collectionTypeKey: 'graph',
        },
      ],
    }),
  listRecords: () =>
    Promise.resolve({
      records: [
        {
          id: STUB_RECORD_ID,
          sourceKey: 'roam',
          recordTypeKey: 'note_page',
          modality: 'TEXT',
          resources: {
            recordMarkdownUri: `exomem://record/${STUB_RECORD_ID}?view=agent&version=current`,
          },
        },
      ],
    }),
  resolvePerson: () =>
    Promise.resolve({
      matches: [
        {
          person: {
            id: '55555555-5555-4555-8555-555555555555',
            displayName: 'Alice',
            isPrimaryUser: false,
          },
          identities: [],
          score: 1,
          reasons: ['exact_match'],
        },
      ],
    }),
  readAsset: (request) =>
    request.assetId === STUB_ASSET_ID
      ? Promise.resolve({
          asset: {
            id: STUB_ASSET_ID,
            modality: 'IMAGE',
            roleKey: 'referenced_asset',
            mimeType: 'image/png',
            fileSizeBytes: 68,
            uri: `exomem://asset/${STUB_ASSET_ID}?variant=original`,
            thumbnailUri: `exomem://asset/${STUB_ASSET_ID}?variant=thumbnail`,
            sourceKey: 'roam',
          },
          variant: request.variant ?? 'original',
          mimeType: request.variant === 'thumbnail' ? 'image/jpeg' : 'image/png',
          bytes: Buffer.from(STUB_PNG_BASE64, 'base64'),
        })
      : Promise.reject(new Error(`No media asset with id "${request.assetId}".`)),
});
