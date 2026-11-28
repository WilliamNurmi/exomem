import { SOURCE_REGISTRY, SourceDefinition } from './registry';

// Generated documentation for docs/sources.md (`pnpm sources:docs`).
export const renderSourcesDocument = (): string =>
  [
    '# Sources',
    '',
    'Generated from `src/sources/registry.ts` by `pnpm sources:docs`. Do not edit by hand.',
    '',
    '`pnpm sources:status` shows which of these have exports on this machine and how many records are ingested; `pnpm sources:guide <key>` prints the export playbook for one source.',
    '',
    'Status: `implemented` sources import from their export; `needs-external-tool` sources import too, but their input comes from a tool Exomem does not ship (see Requirements); `export-only` sources have no importer yet, so keep the raw export for a future one.',
    '',
    '| Key | Source | Status | Ingest | Exports go to | Docs |',
    '| --- | --- | --- | --- | --- | --- |',
    ...SOURCE_REGISTRY.map(renderSourceRow),
    '',
    '## Export playbooks',
    '',
    ...SOURCE_REGISTRY.flatMap(renderPlaybookSection),
  ].join('\n');

const renderSourceRow = (definition: SourceDefinition): string =>
  `| \`${definition.key}\` | ${definition.displayName} | ${definition.status} | ${definition.ingest === undefined ? '—' : `\`${definition.ingest.command}\``} | ${definition.exportPlaybook.placement.replace(/\|/gu, '\\|')} | ${definition.docs.map((doc) => `[${doc}](../${doc})`).join(', ')} |`;

export const renderPlaybookSection = (definition: SourceDefinition): readonly string[] => [
  `### ${definition.displayName} (\`${definition.key}\`)`,
  '',
  definition.exportPlaybook.summary,
  '',
  ...definition.exportPlaybook.steps.map((step, index) => `${index + 1}. ${step}`),
  '',
  `- Arrival: ${definition.exportPlaybook.arrival}`,
  `- Placement: ${definition.exportPlaybook.placement}`,
  ...(definition.exportPlaybook.automationHint === undefined
    ? []
    : [`- With the user's browser tool (only after they agree): ${definition.exportPlaybook.automationHint}`]),
  ...(definition.ingest === undefined
    ? ['- Ingest: not implemented yet; keep the raw export for a future ingester.']
    : [
        `- Ingest: \`${definition.ingest.command}\` (parameters: target \`${definition.ingest.parameterTarget}\` in docs/configuration.md)`,
        ...(definition.ingest.requirements === undefined ? [] : [`- Requirements: ${definition.ingest.requirements}`]),
      ]),
  '',
];
