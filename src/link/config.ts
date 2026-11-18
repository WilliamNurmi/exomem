import { hostname } from 'node:os';

import { createTargetParameterReader } from '../config/environment-parameters';
import { resolveRepositoryPath } from '../config/repository-paths';
import { McpHttpConfig, readMcpHttpConfig } from '../mcp/http-config';

import { LINK_LIMITS } from './protocol';

export interface LocalServerTarget {
  readonly mcpUrl: string;
  readonly healthUrl: string;
  readonly token: string;
}

export interface LinkConfig {
  readonly pairingBaseUrl: string;
  readonly statePath: string;
  readonly statusPath: string;
  readonly deviceName: string;
  readonly maxConcurrentRequests: number;
  readonly requestTimeoutMs: number;
  readonly demo: boolean;
  readonly localServer: LocalServerTarget;
  readonly mcpHttp: McpHttpConfig;
}

const DEFAULT_STATE_PATH = 'local/link.json';
const MAX_DEVICE_NAME_LENGTH = 64;
const LOOPBACK_HOSTNAMES = ['127.0.0.1', '::1', '[::1]', 'localhost'];
const WILDCARD_HOSTS = ['0.0.0.0', '::', '[::]'];

export const readLinkConfig = (environment: NodeJS.ProcessEnv = process.env): LinkConfig => {
  const readRaw = createTargetParameterReader('link', environment);
  const mcpHttp = readMcpHttpConfig(environment);
  const statePath = resolveRepositoryPath(readRaw('statePath') ?? DEFAULT_STATE_PATH);

  return {
    pairingBaseUrl: assertSecureUrl(
      requireValue(readRaw('pairingBaseUrl'), 'EXOMEM_LINK_PAIRING_URL'),
      'https:',
      'http:',
      'EXOMEM_LINK_PAIRING_URL',
    ).replace(/\/+$/u, ''),
    statePath,
    statusPath: deriveStatusPath(statePath),
    deviceName: normalizeDeviceName(readRaw('deviceName') ?? hostname()),
    maxConcurrentRequests: parsePositiveInteger(
      requireValue(readRaw('maxConcurrentRequests'), 'EXOMEM_LINK_CONCURRENCY'),
      'EXOMEM_LINK_CONCURRENCY',
      64,
    ),
    requestTimeoutMs: parsePositiveInteger(
      requireValue(readRaw('requestTimeoutMs'), 'EXOMEM_LINK_REQUEST_TIMEOUT_MS'),
      'EXOMEM_LINK_REQUEST_TIMEOUT_MS',
      LINK_LIMITS.requestTimeoutMs,
    ),
    demo: mcpHttp.demo,
    localServer: buildLocalServerTarget(mcpHttp),
    mcpHttp,
  };
};

// Relay and pairing traffic carries device tokens, so plain ws/http is only
// accepted towards this machine (local development and tests).
export const assertSecureUrl = (
  value: string,
  secureProtocol: string,
  loopbackOnlyProtocol: string,
  envVar: string,
): string => {
  const parsed = parseUrl(value, envVar);

  if (parsed.protocol === secureProtocol) {
    return value;
  }

  if (parsed.protocol === loopbackOnlyProtocol && LOOPBACK_HOSTNAMES.includes(parsed.hostname)) {
    return value;
  }

  throw new Error(
    `${envVar} must use ${secureProtocol}// (${loopbackOnlyProtocol}// is accepted only for loopback hosts), got "${value}".`,
  );
};

export const buildLocalServerTarget = (mcpHttp: McpHttpConfig): LocalServerTarget => {
  const host = WILDCARD_HOSTS.includes(mcpHttp.host) ? '127.0.0.1' : mcpHttp.host;
  const origin = `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${String(mcpHttp.port)}`;

  return {
    mcpUrl: `${origin}/mcp`,
    healthUrl: `${origin}/healthz`,
    token: mcpHttp.token,
  };
};

const deriveStatusPath = (statePath: string): string =>
  statePath.endsWith('.json') ? `${statePath.slice(0, -'.json'.length)}.status.json` : `${statePath}.status.json`;

const normalizeDeviceName = (value: string): string => {
  const normalized = value.replace(/\.local$/u, '').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim();

  return (normalized.length > 0 ? normalized : 'exomem-device').slice(0, MAX_DEVICE_NAME_LENGTH);
};

const parseUrl = (value: string, envVar: string): URL => {
  try {
    return new URL(value);
  } catch {
    throw new Error(`${envVar} is not a valid URL: "${value}".`);
  }
};

const requireValue = (value: string | undefined, envVar: string): string => {
  if (value === undefined) {
    throw new Error(`${envVar} is not set.`);
  }

  return value;
};

const parsePositiveInteger = (value: string, envVar: string, maximum: number): number => {
  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > maximum) {
    throw new Error(`${envVar} must be an integer between 1 and ${String(maximum)}, got "${value}".`);
  }

  return parsed;
};
