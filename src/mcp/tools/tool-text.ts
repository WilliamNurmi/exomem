import {
  CapabilitiesResponse,
  ExpandResponse,
  GetResponse,
  RecordAssetSummary,
  ListCollectionsResponse,
  ListRecordsResponse,
  ResolvePersonResponse,
  SearchResponse,
} from '../../query';

const SEARCH_PASSAGE_PREVIEW_CHARS = 220;

export const renderSearchToolText = (response: SearchResponse): string => {
  if (response.hits.length === 0) {
    return 'No search hits. Refine query/filter or broaden time/source scope.';
  }

  return [
    `Search returned ${response.hits.length} record hit(s).`,
    ...response.hits.map((hit, hitIndex) =>
      [
        `[${hitIndex + 1}] ${hit.record.recordTypeKey} | ${hit.record.id}`,
        `source=${hit.record.sourceKey} version=${hit.version.id} uri=${hit.resources.recordMarkdownUri}`,
        ...(hit.passages.length === 0
          ? ['(no passages)']
          : hit.passages.flatMap((passage, passageIndex) => [
              `passage ${passageIndex + 1}/${hit.passages.length} ref=${passage.passageRef}`,
              `rank=${passage.anchorRank ?? 'n/a'} score=${formatScore(passage.score?.semantic)}${passage.score?.matchKind === undefined ? '' : ` match=${passage.score.matchKind}`}${passage.score?.pinned === true ? ' pinned' : ''} label=${passage.orientingLabel ?? 'n/a'}`,
              truncateText(passage.text, SEARCH_PASSAGE_PREVIEW_CHARS),
              ...(passageIndex < hit.passages.length - 1 ? ['...'] : []),
            ])),
      ].join('\n'),
    ),
    response.nextCursor === undefined
      ? 'No nextCursor.'
      : `nextCursor=${response.nextCursor}`,
  ].join('\n\n');
};

export const renderGetToolText = (
  response: GetResponse,
  unavailableThumbnails: readonly {
    readonly asset: RecordAssetSummary;
    readonly reason: string;
  }[] = []
): string =>
  [
    renderGetBodyText(response),
    response.related?.reactions && renderReactions(response.related.reactions),
    renderGetAssetsText(response.related?.assets ?? [], unavailableThumbnails),
  ]
    .filter((part) => part && part.length > 0)
    .join('\n\n');

const renderReactions = (
  summary: NonNullable<NonNullable<GetResponse['related']>['reactions']>
): string =>
  [
    'Reactions (' + summary.coverage + ')',
    ...summary.items.map((r) =>
      [
        r.emoji,
        r.unattributedCount !== undefined
          ? String(r.unattributedCount) + ' unattributed'
          : (r.actor ?? 'Unknown actor'),
        r.at,
        r.status === 'retained' ? '(retained from an earlier export)' : null,
      ]
        .filter(Boolean)
        .join(' ')
    ),
  ].join('\n');

const renderGetBodyText = (response: GetResponse): string => {
  if (response.text !== undefined) {
    return response.text;
  }

  const sections = response.sections ?? [];

  if (sections.length === 0) {
    return `Record ${response.record.id} has no text in this page.`;
  }

  return sections
    .map((section, index) =>
      [
        `## Section ${index + 1}`,
        `passageRef: ${section.passageRef}`,
        section.orientingLabel === undefined
          ? undefined
          : `label: ${section.orientingLabel}`,
        section.text,
      ]
        .filter((line): line is string => line !== undefined)
        .join('\n'),
    )
    .join('\n\n');
};

// Lists the record's assets by URI so a host can read them as resources;
// thumbnails that could not be rendered say why instead of vanishing.
const renderGetAssetsText = (
  assets: readonly RecordAssetSummary[],
  unavailableThumbnails: readonly { readonly asset: RecordAssetSummary; readonly reason: string }[],
): string => {
  if (assets.length === 0) {
    return '';
  }

  const reasonByAssetId = new Map(unavailableThumbnails.map((entry) => [entry.asset.id, entry.reason]));
  const lines = assets.map((asset) => {
    const size = asset.fileSizeBytes === undefined ? '' : ` ${String(asset.fileSizeBytes)} bytes`;
    const thumbnail = asset.thumbnailUri === undefined ? '' : ` | thumbnail: ${asset.thumbnailUri}`;
    const reason = reasonByAssetId.get(asset.id);

    return `- ${asset.modality.toLowerCase()} ${asset.mimeType ?? 'unknown type'}${size} (${asset.roleKey}): ${asset.uri}${thumbnail}${reason === undefined ? '' : ` | thumbnail unavailable: ${reason}`}`;
  });

  return ['## Assets', ...lines].join('\n');
};

export const renderCapabilitiesToolText = (
  response: CapabilitiesResponse,
): string =>
  [
    `${response.service.name} | ${response.service.description}`,
    `serverVersion=${response.serverVersion} schemaVersion=${response.schemaVersion}`,
    `sources=${response.sources.length} recordTypeKeys=${response.recordTypeKeys.length} relationTypeKeys=${response.relationTypeKeys.length}`,
    `defaults.search mode=${response.defaults.search.mode} topK=${response.defaults.search.topK} maxTopK=${response.defaults.search.maxTopK}`,
    `defaults.search queryInstruction=${JSON.stringify(response.defaults.search.queryInstruction)}`,
    `defaults.search queryInstructionGuide.pattern=${JSON.stringify(response.defaults.search.queryInstructionGuide.pattern)}`,
    `defaults.search queryInstructionGuide.rules=${response.defaults.search.queryInstructionGuide.rules.join(' | ')}`,
    `defaults.search queryInstructionGuide.examples=${response.defaults.search.queryInstructionGuide.examples
      .map((example) => `${example.label}: ${example.instruction}`)
      .join(' | ')}`,
    `defaults.search scoring.semantic=${response.defaults.search.scoring.semantic.formula} | ${response.defaults.search.scoring.semantic.interpretation}`,
    `defaults.search scoring.semantic bands=${response.defaults.search.scoring.semantic.observedBands} | ${response.defaults.search.scoring.semantic.noRealHitHint}`,
    `defaults.get textView=${response.defaults.get.textView} format=${response.defaults.get.format} maxChars=${response.defaults.get.maxChars}`,
    response.feedback.dogfoodingLogPath === undefined
      ? `feedback: report one-line service findings with ${response.feedback.tool}`
      : `feedback: report one-line service findings with ${response.feedback.tool} or append to ${response.feedback.dogfoodingLogPath} (- YYYY-MM-DD [kind] area — finding)`,
    `access channel=${response.access.channel} remoteExposurePolicy=${response.access.remoteExposurePolicy}${response.access.remoteExposurePolicy === 'applied' ? ' (sources or collections the user marked local-only are hidden on this connection)' : ''}`,
    response.internals === undefined
      ? 'internals=omitted (set includeInternals=true to inspect chunk/view mappings)'
      : `internals chunkTypes=${response.internals.chunkTypes.length} viewMappings=${response.internals.viewMappings.length}`,
  ].join('\n');

export const renderExpandToolText = (response: ExpandResponse): string =>
  [
    `Focus record: ${response.focus.record.id} (${response.focus.record.recordTypeKey})`,
    `outline ancestors=${response.outline?.ancestors.length ?? 0} siblings=${response.outline?.siblings.length ?? 0} children=${response.outline?.children.length ?? 0}`,
    `temporal before=${response.temporal?.before.length ?? 0} after=${response.temporal?.after.length ?? 0}`,
    `links outgoing=${response.links?.outgoing.length ?? 0} incoming=${response.links?.incoming.length ?? 0}`,
  ].join('\n');

export const renderListCollectionsToolText = (
  response: ListCollectionsResponse,
): string =>
  response.collections.length === 0
    ? 'No collections found.'
    : [
        `Collections: ${response.collections.length}`,
        ...response.collections.map((collection, index) =>
          `${index + 1}. ${collection.id} | ${collection.sourceKey} | ${collection.collectionTypeKey} | ${collection.title ?? '(untitled)'}`,
        ),
        response.nextCursor === undefined
          ? 'No nextCursor.'
          : `nextCursor=${response.nextCursor}`,
      ].join('\n');

export const renderListRecordsToolText = (
  response: ListRecordsResponse,
): string =>
  response.records.length === 0
    ? 'No records found.'
    : [
        `Records: ${response.records.length}`,
        ...response.records.map((record, index) =>
          `${index + 1}. ${record.id} | ${record.recordTypeKey} | ${record.sourceKey} | uri=${record.resources.recordMarkdownUri}`,
        ),
        response.nextCursor === undefined
          ? 'No nextCursor.'
          : `nextCursor=${response.nextCursor}`,
      ].join('\n');

export const renderResolvePersonToolText = (
  response: ResolvePersonResponse,
): string =>
  response.matches.length === 0
    ? 'No people matched.'
    : [
        `Person matches: ${response.matches.length}`,
        ...response.matches.map((match, index) =>
          `${index + 1}. ${match.person.id} | ${match.person.displayName ?? '(unnamed)'} | score=${match.score.toFixed(3)}`,
        ),
      ].join('\n');

const formatScore = (value: number | undefined): string =>
  value === undefined ? 'n/a' : value.toFixed(4);

const truncateText = (value: string, maxCharacters: number): string =>
  value.length <= maxCharacters
    ? value
    : `${value.slice(0, Math.max(0, maxCharacters - 1))}…`;
