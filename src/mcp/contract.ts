// The tool contract every Exomem build serves: names, titles, annotations and
// whether a tool may run without an exomem.io sign-in. The relay uses the
// anonymous list and refuses devices whose contract version is below its minimum.
// Bump TOOL_CONTRACT_VERSION whenever names, titles, annotations or input schemas change.
export const TOOL_CONTRACT_VERSION = 3;

export type ExomemToolName =
  | 'about'
  | 'capabilities'
  | 'search'
  | 'get'
  | 'expand'
  | 'list_collections'
  | 'list_records'
  | 'resolve_person'
  | 'log_feedback';

export interface ExomemToolAnnotations {
  readonly title: string;
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

// OAuth scopes exomem.io issues; hosts request them when linking an account.
export const EXOMEM_OAUTH_SCOPES = {
  read: 'exomem:read',
  feedback: 'exomem:feedback',
} as const;

export type ExomemOAuthScope = (typeof EXOMEM_OAUTH_SCOPES)[keyof typeof EXOMEM_OAUTH_SCOPES];

export type ExomemToolSecurityScheme =
  | { readonly type: 'noauth' }
  | { readonly type: 'oauth2'; readonly scopes: readonly ExomemOAuthScope[] };

export interface ExomemToolContractEntry {
  readonly name: ExomemToolName;
  readonly title: string;
  readonly access: 'anonymous' | 'protected';
  readonly scope: ExomemOAuthScope;
  readonly annotations: ExomemToolAnnotations;
}

const readOnlyTool = (
  name: ExomemToolName,
  title: string,
  access: ExomemToolContractEntry['access'],
): ExomemToolContractEntry => ({
  name,
  title,
  access,
  scope: EXOMEM_OAUTH_SCOPES.read,
  annotations: {
    title,
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
});

export const EXOMEM_TOOL_CONTRACT: readonly ExomemToolContractEntry[] = [
  readOnlyTool('about', 'About Exomem', 'anonymous'),
  readOnlyTool('capabilities', 'Exomem capabilities', 'anonymous'),
  readOnlyTool('search', 'Search memories', 'protected'),
  readOnlyTool('get', 'Open memory record', 'protected'),
  readOnlyTool('expand', 'Expand record context', 'protected'),
  readOnlyTool('list_collections', 'List collections', 'protected'),
  readOnlyTool('list_records', 'List records', 'protected'),
  readOnlyTool('resolve_person', 'Find person', 'protected'),
  {
    name: 'log_feedback',
    title: 'Report Exomem feedback',
    access: 'protected',
    scope: EXOMEM_OAUTH_SCOPES.feedback,
    annotations: {
      title: 'Report Exomem feedback',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
];

export const ANONYMOUS_TOOL_NAMES: readonly ExomemToolName[] = EXOMEM_TOOL_CONTRACT.filter(
  (entry) => entry.access === 'anonymous',
).map((entry) => entry.name);

export const getToolContractEntry = (name: ExomemToolName): ExomemToolContractEntry => {
  const entry = EXOMEM_TOOL_CONTRACT.find((candidate) => candidate.name === name);

  if (entry === undefined) {
    throw new Error(`Tool "${name}" is missing from the Exomem tool contract.`);
  }

  return entry;
};

// ChatGPT reads per-tool auth from `securitySchemes`: anonymous tools list both
// `noauth` and `oauth2` (mixed auth), protected tools only `oauth2`. Served under
// `_meta`, because this SDK drops unknown top-level descriptor fields.
export const buildToolSecuritySchemes = (
  entry: ExomemToolContractEntry,
): readonly ExomemToolSecurityScheme[] =>
  entry.access === 'anonymous'
    ? [{ type: 'noauth' }, { type: 'oauth2', scopes: [entry.scope] }]
    : [{ type: 'oauth2', scopes: [entry.scope] }];
