import { QueryChannel } from '../query';

// Per-request context for one MCP server instance. `direct` is a host talking to
// this machine (stdio or local HTTP); `relay` is a request forwarded by the
// exomem.io link daemon. `demo` marks the hosted demo workspace.
export interface ExomemMcpContext {
  readonly channel: QueryChannel;
  readonly demo: boolean;
  // Whether the remote exposure policy scopes this channel's services
  // (EXOMEM_MCP_POLICY_CHANNELS); instructions and access metadata say so.
  readonly policyApplied: boolean;
  // The file log_feedback appends to; direct callers are told, relay callers
  // never learn a local path. Unset means the default dogfooding log.
  readonly feedbackLogPath?: string;
}

export const DIRECT_MCP_CONTEXT: ExomemMcpContext = {
  channel: 'direct',
  demo: false,
  policyApplied: false,
};

export const EXOMEM_SETUP_URL = 'https://exomem.io/setup';

export const DEMO_NOTICE = `Demo workspace: synthetic sample memories, not your data. Set up your own Exomem: ${EXOMEM_SETUP_URL}`;

export const CHANNEL_HEADER_NAME = 'x-exomem-channel';

export const parseChannelHeader = (value: string | undefined): QueryChannel => {
  const normalized = value?.trim().toLowerCase();

  if (normalized === undefined || normalized.length === 0 || normalized === 'direct') {
    return 'direct';
  }

  if (normalized === 'relay') {
    return 'relay';
  }

  throw new Error(`Unsupported ${CHANNEL_HEADER_NAME} header value "${value ?? ''}".`);
};
