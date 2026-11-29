import { z } from 'zod';

import { DOGFOODING_FINDING_KINDS } from '../query/dogfooding';
import { QUERY_INSTRUCTION_GUIDE } from '../query/query-instruction-guidance';

// All tool inputs use strictObject: a misplaced key (for example a top-level
// recordTypeKeys instead of filter.recordTypeKeys) must fail fast instead of
// being silently stripped and returning unfiltered results.
const CAPABILITIES_HINT = 'Discover valid values with the capabilities tool.';

const QUERY_INSTRUCTION_DESCRIPTION = [
  'Optional one-sentence embedding instruction.',
  `Compose as: ${QUERY_INSTRUCTION_GUIDE.pattern}`,
  'Include hidden conversational context when needed, the desired match/relation, and the search space.',
  'Do not include Instruct: or Query: labels; Exomem adds them.',
  `Examples: ${QUERY_INSTRUCTION_GUIDE.examples
    .map((example) => example.instruction)
    .join(' | ')}`,
].join(' ');

const idRefSchema = z.strictObject({
  id: z.string().uuid().describe('Internal record UUID.'),
}).describe('Reference a record by internal UUID.');

const externalRefSchema = z.strictObject({
  sourceKey: z.string().min(1).describe(`Source key. ${CAPABILITIES_HINT}`),
  recordTypeKey: z.string().min(1).describe(`Record type key. ${CAPABILITIES_HINT}`),
  externalId: z
    .string()
    .min(1)
    .describe(
      'Source-native record identifier. Note pages accept the vault-relative path with or without the .md extension ("Folder/Note" or "Folder/Note.md"); note blocks additionally accept "Folder/Note#^anchor" addresses.',
    ),
}).describe('Reference a record by source key + record type key + external id.');

const recordRefSchema = z
  .union([idRefSchema, externalRefSchema])
  .describe('Record reference. Prefer id when available.');

const timeBoundSchema = z.union([
  z.string().datetime({ offset: true }),
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/u),
]);

const timeRangeSchema = z.strictObject({
  gte: timeBoundSchema
    .optional()
    .describe(
      'Inclusive lower bound: ISO-8601 datetime, or a date-only YYYY-MM-DD interpreted as the START of that local day in the configured home timezone (default Europe/Helsinki).',
    ),
  lte: timeBoundSchema
    .optional()
    .describe(
      'Inclusive upper bound: ISO-8601 datetime, or a date-only YYYY-MM-DD interpreted as the END of that local day in the configured home timezone (default Europe/Helsinki). gte=lte=YYYY-MM-DD selects exactly one local day (daily notes included).',
    ),
}).describe('Inclusive datetime range filter. Date-only values map to whole local days.');

const metadataPredicateSchema = z.discriminatedUnion('op', [
  z.strictObject({
    path: z.string().min(1).describe('Metadata path expression.'),
    op: z.literal('exists').describe('Match when the metadata path exists.'),
  }),
  z.strictObject({
    path: z.string().min(1).describe('Metadata path expression.'),
    op: z.literal('eq').describe('Match when metadata value equals `value`.'),
    value: z.unknown().describe('Value for equality comparison.'),
  }),
  z.strictObject({
    path: z.string().min(1).describe('Metadata path expression.'),
    op: z.literal('contains').describe('Match when metadata contains `value`.'),
    value: z.unknown().describe('Value for containment comparison.'),
  }),
]);

const filterSchema = z.strictObject({
  sourceKeys: z.array(z.string().min(1)).optional().describe(`Restrict to source keys. ${CAPABILITIES_HINT}`),
  sourceCategoryKeys: z
    .array(z.string().min(1))
    .optional()
    .describe(`Restrict to source categories (for example messaging or notes). ${CAPABILITIES_HINT}`),
  collectionIds: z.array(z.string().uuid()).optional().describe('Restrict to collection UUIDs.'),
  collectionTypeKeys: z
    .array(z.string().min(1))
    .optional()
    .describe(`Restrict to collection type keys. ${CAPABILITIES_HINT}`),
  recordTypeKeys: z
    .array(z.string().min(1))
    .optional()
    .describe(`Restrict to record type keys. ${CAPABILITIES_HINT}`),
  modalities: z
    .array(z.enum(['TEXT', 'AUDIO', 'IMAGE', 'VIDEO', 'LOCATION', 'MIXED']))
    .optional()
    .describe('Restrict by content modality.'),
  occurredAt: timeRangeSchema.optional().describe('Filter using Record.occurredAt.'),
  startAt: timeRangeSchema.optional().describe('Filter using RecordVersion.startAt.'),
  endAt: timeRangeSchema.optional().describe('Filter using RecordVersion.endAt.'),
  people: z
    .strictObject({
      personIds: z.array(z.string().uuid()).optional().describe('Filter by canonical person UUIDs.'),
      identityIds: z.array(z.string().uuid()).optional().describe('Filter by source-specific identity UUIDs.'),
      nameQuery: z.string().min(1).optional().describe('Name text match across author and participant names.'),
      rolesAnyOf: z.array(z.string().min(1)).optional().describe('Participant role keys to match.'),
      includeAuthor: z.boolean().optional().describe('Include author fields in people matching.'),
      includeParticipants: z.boolean().optional().describe('Include participant fields in people matching.'),
    })
    .optional()
    .describe('People-aware filtering; resolve IDs first with resolve_person when needed.'),
  location: z
    .strictObject({
      capturedAt: timeRangeSchema.optional().describe('Filter using location capture timestamps.'),
    })
    .optional()
    .describe('Location-based filtering over record locations.'),
  metadata: z.array(metadataPredicateSchema).optional().describe('Metadata predicate filters.'),
  hasOutgoingRelations: z
    .strictObject({
      relationTypeKeys: z
        .array(z.string().min(1))
        .optional()
        .describe(`Match outgoing relation types. ${CAPABILITIES_HINT}`),
      to: recordRefSchema.optional().describe('Restrict to relations targeting this record.'),
    })
    .optional()
    .describe('Require matching outgoing record relations.'),
  hasIncomingRelations: z
    .strictObject({
      relationTypeKeys: z
        .array(z.string().min(1))
        .optional()
        .describe(`Match incoming relation types. ${CAPABILITIES_HINT}`),
      from: recordRefSchema.optional().describe('Restrict to relations originating from this record.'),
    })
    .optional()
    .describe('Require matching incoming record relations.'),
}).describe('Reusable filter object used by search and list_records.');

export const capabilitiesInputSchema = z.strictObject({
  includeStats: z.boolean().optional().describe('Include optional server stats payload when available.'),
  includeInternals: z
    .boolean()
    .optional()
    .describe('Include debug internals (chunk types, profiles, and view mappings).'),
  includeMappings: z
    .boolean()
    .optional()
    .describe('Deprecated alias for includeInternals.'),
}).describe('Service introspection flags.');

export const searchInputSchema = z.strictObject({
  query: z.string().min(1).describe('Free-text query string.'),
  queryInstruction: z
    .string()
    .min(1)
    .optional()
    .describe(QUERY_INSTRUCTION_DESCRIPTION),
  mode: z
    .enum(['semantic', 'lexical', 'hybrid'])
    .optional()
    .describe(
      'Retrieval mode; defaults to hybrid (semantic ANN fused with lexical matching, exact title/alias/path/phrase matches pinned first). Use semantic for pure embedding similarity, lexical for exact/keyword-only matching without the embedding service.',
    ),
  textView: z
    .enum(['canonical', 'rendered'])
    .optional()
    .describe('Which text view to search over.'),
  filter: filterSchema.optional().describe('Structured constraints applied before ranking.'),
  topK: z.number().int().positive().optional().describe('Maximum number of passages to return.'),
  cursor: z.string().min(1).optional().describe('Pagination token from a previous search response.'),
  includeInternals: z
    .boolean()
    .optional()
    .describe('Include debug internals (merged chunk anchors, view choices, and overlap metadata).'),
  includeHighlights: z
    .boolean()
    .optional()
    .describe(
      'Include highlights on passages: char offset ranges into passage.text covering query (or query token) matches, when locatable.',
    ),
  includeFacets: z.boolean().optional().describe('Include facet buckets for quick filter exploration.'),
  chunkTypeKeys: z
    .array(z.string().min(1))
    .optional()
    .describe(`Debug-only override for chunk types. Requires includeInternals=true. ${CAPABILITIES_HINT}`),
  profileKey: z
    .string()
    .min(1)
    .optional()
    .describe(`Debug-only override for chunk profile. Requires includeInternals=true. ${CAPABILITIES_HINT}`),
}).describe('Primary retrieval tool input.');

export const getInputSchema = z.strictObject({
  target: z.union([
    z.strictObject({
      ref: recordRefSchema.describe('Open a record directly.'),
    }),
    z.strictObject({
      passageRef: z.string().min(1).describe('Open a passage from search results (recommended).'),
    }),
    z.strictObject({
      textChunkId: z.string().uuid().describe('Debug-only: open directly from a chunk id.'),
    }),
  ]).describe('Either open by record reference, passageRef, or (debug-only) textChunkId.'),
  version: z
    .union([z.literal('current'), z.number().int().positive()])
    .optional()
    .describe('Record version selector.'),
  textView: z
    .enum(['canonical', 'rendered', 'agent'])
    .optional()
    .describe('Requested output text view.'),
  format: z
    .enum(['markdown', 'json', 'both'])
    .optional()
    .describe('Output payload format.'),
  include: z
    .strictObject({
      metadata: z.boolean().optional().describe('Include record and record-version metadata.'),
      participants: z.boolean().optional().describe('Include author/participant details.'),
      reactions: z.boolean().optional().describe('Include observed and historically retained reactions on this message.'),
      reactionSnapshot: z.string().min(1).optional().describe('Read reaction evidence from a particular source snapshot.'),
      relationsSummary: z.boolean().optional().describe('Include relation count summaries by relation type.'),
      rawProvenance: z.boolean().optional().describe('Include raw ingestion provenance details.'),
      assets: z.boolean().optional().describe('Include linked media assets as exomem://asset URIs (read them as resources; ?variant=thumbnail for images). Thumbnails of the first images also arrive as image content.'),
      locations: z.boolean().optional().describe('Include associated geo-location points.'),
    })
    .optional()
    .describe('Optional related payload sections.'),
  includeInternals: z
    .boolean()
    .optional()
    .describe('Include debug internals (chunk ids/window details).'),
  sectionCursor: z
    .string()
    .min(1)
    .optional()
    .describe('Pagination cursor for sectioned reads of long records.'),
  maxChars: z.number().int().positive().optional().describe('Target maximum text size for the response page.'),
  chunkWindow: z
    .strictObject({
      before: z.number().int().nonnegative().optional().describe('Chunks before focus chunk when using textChunkId target.'),
      after: z.number().int().nonnegative().optional().describe('Chunks after focus chunk when using textChunkId target.'),
    })
    .optional()
    .describe('Debug-only context window around a focused text chunk (textChunkId target only).'),
}).describe('Open one record or a chunk hit with optional context.');

export const expandInputSchema = z.strictObject({
  ref: recordRefSchema.describe('Focus record to expand around.'),
  textView: z.enum(['canonical', 'rendered']).optional().describe('Text view used for returned snippets.'),
  outline: z
    .strictObject({
      relationTypeKey: z.literal('outline_parent').optional().describe('Outline relation key (currently outline_parent).'),
      ancestorsDepth: z.number().int().nonnegative().optional().describe('How many outline ancestor levels to include.'),
      childrenDepth: z.number().int().nonnegative().optional().describe('How many outline child levels to include.'),
      includeSiblings: z.boolean().optional().describe('Include outline siblings of the focus node.'),
      siblingLimit: z.number().int().positive().optional().describe('Maximum sibling records to return.'),
    })
    .optional()
    .describe('Outline neighborhood expansion controls.'),
  temporalContext: z
    .strictObject({
      withinCollection: z.boolean().optional().describe('Restrict temporal neighbors to the same collection.'),
      before: z.number().int().nonnegative().optional().describe('Number of earlier temporal neighbors.'),
      after: z.number().int().nonnegative().optional().describe('Number of later temporal neighbors.'),
    })
    .optional()
    .describe('Temporal neighborhood controls.'),
  links: z
    .strictObject({
      outgoing: z
        .strictObject({
          relationTypeKeys: z
            .array(z.string().min(1))
            .optional()
            .describe(
              `Restrict outgoing links to relation type keys; when omitted, outline edges are excluded (the outline section reports them). ${CAPABILITIES_HINT}`,
            ),
          limit: z.number().int().positive().optional().describe('Maximum outgoing edges to return.'),
        })
        .optional()
        .describe('Outgoing link expansion options.'),
      incoming: z
        .strictObject({
          relationTypeKeys: z
            .array(z.string().min(1))
            .optional()
            .describe(
              `Restrict incoming links to relation type keys; when omitted, outline edges are excluded (the outline section reports them). ${CAPABILITIES_HINT}`,
            ),
          limit: z.number().int().positive().optional().describe('Maximum incoming edges to return.'),
        })
        .optional()
        .describe('Incoming link expansion options.'),
      hops: z
        .number()
        .int()
        .min(0)
        .max(2)
        .optional()
        .describe('Graph expansion depth. 0 means direct links only; 2 can include a small subgraph.'),
    })
    .optional()
    .describe('Graph-link neighborhood controls.'),
  include: z
    .strictObject({
      recordSnippets: z.boolean().optional().describe('Include short text snippets for neighboring records.'),
      edgeMetadata: z.boolean().optional().describe('Include relation metadata on returned edges.'),
    })
    .optional()
    .describe('Optional payload enrichment flags.'),
}).describe('Expand a focus record into outline, temporal, and relation neighborhoods.');

export const listCollectionsInputSchema = z.strictObject({
  query: z.string().min(1).optional().describe('Text query for collection title/path matching.'),
  filter: z
    .strictObject({
      sourceKeys: z.array(z.string().min(1)).optional().describe(`Restrict to source keys. ${CAPABILITIES_HINT}`),
      collectionTypeKeys: z
        .array(z.string().min(1))
        .optional()
        .describe(`Restrict to collection type keys. ${CAPABILITIES_HINT}`),
      personId: z.string().uuid().optional().describe('Return collections where this person participates.'),
    })
    .optional()
    .describe('Collection filter constraints.'),
  limit: z.number().int().positive().optional().describe('Maximum collections per page.'),
  cursor: z.string().min(1).optional().describe('Pagination token from a previous list_collections response.'),
}).describe('Collection browsing input.');

export const listRecordsInputSchema = z.strictObject({
  reaction: z.strictObject({
    emoji: z.string().min(1).optional(),
    actorKey: z.string().min(1).optional(),
    actor: z.string().min(1).optional(),
    status: z.enum(['observed', 'retained']).optional(),
  }).optional().describe('Match a reaction on the target message, including media-only messages. Actor is the source display label and actorKey is the source identifier.'),
  filter: filterSchema.optional().describe('Structured constraints for timeline/record browsing.'),
  sort: z
    .enum(['occurredAt_asc', 'occurredAt_desc', 'startAt_asc', 'startAt_desc'])
    .optional()
    .describe('Result ordering for timeline browsing.'),
  limit: z.number().int().positive().optional().describe('Maximum records per page.'),
  cursor: z.string().min(1).optional().describe('Pagination token from a previous list_records response.'),
  includeSnippets: z.boolean().optional().describe('Include short text snippets in each record result when available.'),
  textView: z.enum(['canonical', 'rendered']).optional().describe('Snippet/source text view preference.'),
}).describe('Record listing input for timeline or scoped browsing.');

export const resolvePersonInputSchema = z.strictObject({
  query: z.string().min(1).describe('Name/alias text to resolve into person and identity IDs.'),
  sourceKey: z
    .string()
    .min(1)
    .optional()
    .describe(`Optional source constraint when resolving identities. ${CAPABILITIES_HINT}`),
  limit: z.number().int().positive().optional().describe('Maximum person matches to return.'),
}).describe('Resolve human names to stable IDs for use in search/list filters.');

export const logFeedbackInputSchema = z.strictObject({
  kind: z
    .enum(DOGFOODING_FINDING_KINDS)
    .describe('bug | friction | gap | idea | win.'),
  area: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .describe('Exomem tool or feature concerned, for example search or get paging.'),
  finding: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .describe(
      'One sentence about the service behaviour, with a suggestion if any. No memory excerpts, names or personal details.',
    ),
});
