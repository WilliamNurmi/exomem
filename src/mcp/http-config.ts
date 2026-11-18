import { createTargetParameterReader, RawParameterReader } from '../config/environment-parameters';
import { resolveRepositoryPath } from '../config/repository-paths';
import { assertDemoDatabaseUrl } from '../demo/database-name';
import { QueryChannel } from '../query';
import { DOGFOODING_LOG_PATH } from '../query/dogfooding';
import { DEFAULT_REMOTE_EXPOSURE_POLICY_PATH } from '../query/exposure-policy';

export interface McpHttpConfig {
  readonly host: string;
  readonly port: number;
  readonly token: string;
  readonly policyChannels: readonly QueryChannel[];
  readonly demo: boolean;
  readonly exposurePolicyPath: string;
  readonly feedbackLogPath: string;
}

const QUERY_CHANNELS: readonly QueryChannel[] = ['direct', 'relay'];
const MINIMUM_TOKEN_LENGTH = 32;

const createRawParameterReader = (environment: NodeJS.ProcessEnv): RawParameterReader =>
  createTargetParameterReader('mcp_http', environment);

export const readMcpHttpConfigExposurePath = (
  environment: NodeJS.ProcessEnv = process.env,
): string =>
  resolveExposurePolicyPath(createRawParameterReader(environment)('remoteExposurePolicyPath'));

export const readMcpHttpConfig = (
  environment: NodeJS.ProcessEnv = process.env,
): McpHttpConfig => {
  const readRaw = createRawParameterReader(environment);
  const demo = parseBoolean(requireValue(readRaw('mcpDemoMode'), 'EXOMEM_MCP_DEMO_MODE'), 'EXOMEM_MCP_DEMO_MODE');

  // Demo mode answers anonymous relay traffic, so the env must point at the
  // derived `_demo` database and never at a personal one.
  if (demo) {
    assertDemoDatabaseUrl(requireValue(environment.DATABASE_URL, 'DATABASE_URL'));
  }

  return {
    host: requireValue(readRaw('mcpHttpHost'), 'EXOMEM_MCP_HTTP_HOST'),
    port: parsePort(requireValue(readRaw('mcpHttpPort'), 'EXOMEM_MCP_HTTP_PORT')),
    token: parseToken(readRaw('mcpToken')),
    policyChannels: parseChannels(requireValue(readRaw('mcpPolicyChannels'), 'EXOMEM_MCP_POLICY_CHANNELS')),
    demo,
    exposurePolicyPath: resolveExposurePolicyPath(readRaw('remoteExposurePolicyPath')),
    feedbackLogPath: resolveFeedbackLogPath(readRaw('feedbackLogPath')),
  };
};

const requireValue = (value: string | undefined, envVar: string): string => {
  if (value === undefined) {
    throw new Error(`${envVar} is not set.`);
  }

  return value;
};

const parsePort = (value: string): number => {
  const port = Number(value);

  if (!Number.isInteger(port) || port <= 0 || port > 65_535) {
    throw new Error(`EXOMEM_MCP_HTTP_PORT must be an integer between 1 and 65535, got "${value}".`);
  }

  return port;
};

const parseToken = (value: string | undefined): string => {
  if (value === undefined) {
    throw new Error(
      'EXOMEM_MCP_TOKEN is not set. Run `pnpm mcp:token` to generate one into .env.',
    );
  }

  if (value.length < MINIMUM_TOKEN_LENGTH) {
    throw new Error(
      `EXOMEM_MCP_TOKEN must be at least ${MINIMUM_TOKEN_LENGTH} characters; run \`pnpm mcp:token --rotate\` for a new random token.`,
    );
  }

  return value;
};

const parseChannels = (value: string): readonly QueryChannel[] => {
  const entries = value
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0 && entry !== 'none');
  const unknown = entries.filter(
    (entry) => !QUERY_CHANNELS.includes(entry as QueryChannel),
  );

  if (unknown.length > 0) {
    throw new Error(
      `EXOMEM_MCP_POLICY_CHANNELS accepts direct, relay or none; got "${unknown.join(', ')}".`,
    );
  }

  return QUERY_CHANNELS.filter((channel) => entries.includes(channel));
};

const parseBoolean = (value: string, envVar: string): boolean => {
  const normalized = value.toLowerCase();

  if (['1', 'true', 'yes'].includes(normalized)) {
    return true;
  }

  if (['0', 'false', 'no'].includes(normalized)) {
    return false;
  }

  throw new Error(`${envVar} must be true or false, got "${value}".`);
};

const resolveExposurePolicyPath = (value: string | undefined): string =>
  value === undefined || value === 'config/remote-exposure.json'
    ? DEFAULT_REMOTE_EXPOSURE_POLICY_PATH
    : resolveRepositoryPath(value);

const resolveFeedbackLogPath = (value: string | undefined): string =>
  value === undefined ? DOGFOODING_LOG_PATH : resolveRepositoryPath(value);
