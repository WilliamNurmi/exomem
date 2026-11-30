import { createHash, timingSafeEqual } from 'crypto';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';

import { AuthInfo, createMcpHandler, McpRequestContext } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { PrismaClient } from '@prisma/client';

import { createExomemQueryServices, ExomemQueryServices, QueryChannel } from '../query';
import {
  createExposureScopedQueryServices,
  createRemoteExposurePolicyReader,
  inheritTelegramCollectionVisibility,
  RemoteExposurePolicy,
} from '../query/exposure-policy';

import { CHANNEL_HEADER_NAME, ExomemMcpContext, parseChannelHeader } from './context';
import { TOOL_CONTRACT_VERSION } from './contract';
import { McpHttpConfig, readMcpHttpConfig } from './http-config';
import { createMcpServer, readPackageVersion } from './server';

export const MCP_HTTP_MAX_REQUEST_BYTES = 256 * 1024;
const MCP_HTTP_MAX_BATCH_MESSAGES = 10;
export const CLIENT_LABEL_HEADER_NAME = 'x-exomem-client';

const LOOPBACK_HOSTS = ['127.0.0.1', '::1', 'localhost'];
const ALLOWED_LOOPBACK_HOST_HEADERS = ['localhost', '127.0.0.1', '[::1]'];

export interface McpHttpListenerDependencies {
  readonly services: ExomemQueryServices;
  readonly config: McpHttpConfig;
  readonly readExposurePolicy: () => RemoteExposurePolicy | Promise<RemoteExposurePolicy>;
  readonly serverVersion: string;
  readonly log: (line: string) => void;
}

interface RequestOutcome {
  readonly channel?: QueryChannel;
  readonly rpcSummary?: string;
  readonly client?: string;
}

export interface McpHttpApp {
  readonly handleRequest: (request: IncomingMessage, response: ServerResponse) => void;
  readonly close: () => Promise<void>;
}

// Per-request inputs for the MCP server factory travel through the SDK's
// pass-through auth info (`req.auth` → factory `ctx.authInfo`), so one handler
// serves every request.
interface ExomemAuthExtra {
  readonly services: ExomemQueryServices;
  readonly context: ExomemMcpContext;
}

type IncomingMessageWithAuth = IncomingMessage & {
  auth?: AuthInfo;
};

export const createMcpHttpApp = (dependencies: McpHttpListenerDependencies): McpHttpApp => {
  const expectedTokenDigest = digestToken(dependencies.config.token);
  const validateHost = isLoopbackHost(dependencies.config.host);
  const handler = createMcpHandler(
    (requestContext) => {
      const extra = readAuthExtra(requestContext);

      return createMcpServer(extra.services, extra.context);
    },
    {
      legacy: 'stateless',
      responseMode: 'json',
      maxRequestBodySize: MCP_HTTP_MAX_REQUEST_BYTES,
      onerror: (error) => {
        dependencies.log(`[exomem-mcp-http] mcp handler error: ${error.message}`);
      },
    },
  );
  const nodeHandler = toNodeHandler(handler, {
    maxRequestBodySize: MCP_HTTP_MAX_REQUEST_BYTES,
  });

  const handleRequest = (request: IncomingMessage, response: ServerResponse): void => {
    const startedAt = Date.now();
    const outcome: { value: RequestOutcome } = {
      value: {},
    };

    response.on('finish', () => {
      dependencies.log(
        formatAccessLogLine({
          request,
          status: response.statusCode,
          durationMs: Date.now() - startedAt,
          outcome: outcome.value,
        }),
      );
    });

    void routeRequest({
      request,
      response,
      dependencies,
      mcpHandler: nodeHandler,
      expectedTokenDigest,
      validateHost,
      recordOutcome: (value) => {
        outcome.value = {
          ...outcome.value,
          ...value,
        };
      },
    }).catch((error: unknown) => {
      dependencies.log(
        `[exomem-mcp-http] unhandled error: ${error instanceof Error ? error.message : String(error)}`,
      );

      if (!response.headersSent) {
        sendJson(response, 500, jsonRpcError(-32603, 'Internal server error.'));
      } else {
        response.end();
      }
    });
  };

  return {
    handleRequest,
    close: () => handler.close(),
  };
};

const readAuthExtra = (requestContext: McpRequestContext): ExomemAuthExtra => {
  const extra = requestContext.authInfo?.extra as Partial<ExomemAuthExtra> | undefined;

  if (extra?.services === undefined || extra.context === undefined) {
    throw new Error('Exomem MCP request reached the handler without channel context.');
  }

  return {
    services: extra.services,
    context: extra.context,
  };
};

const routeRequest = async (input: {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly dependencies: McpHttpListenerDependencies;
  readonly mcpHandler: ReturnType<typeof toNodeHandler>;
  readonly expectedTokenDigest: Buffer;
  readonly validateHost: boolean;
  readonly recordOutcome: (value: RequestOutcome) => void;
}): Promise<void> => {
  const { request, response, dependencies } = input;
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;

  if (input.validateHost && !isAllowedLoopbackHostHeader(request.headers.host)) {
    sendJson(response, 403, {
      error: 'Host header not allowed for a loopback-bound Exomem server.',
    });
    return;
  }

  if (path === '/healthz' && (request.method === 'GET' || request.method === 'HEAD')) {
    sendJson(response, 200, {
      status: 'ok',
      service: 'exomem',
      serverVersion: dependencies.serverVersion,
      toolContractVersion: TOOL_CONTRACT_VERSION,
      demo: dependencies.config.demo,
    });
    return;
  }

  if (path !== '/mcp') {
    sendJson(response, 404, {
      error: 'Not found. The MCP endpoint is POST /mcp.',
    });
    return;
  }

  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    sendJson(response, 405, {
      error: 'Use stateless Streamable HTTP POST.',
    });
    return;
  }

  if (!hasValidBearerToken(request.headers.authorization, input.expectedTokenDigest)) {
    response.setHeader('WWW-Authenticate', 'Bearer realm="exomem"');
    sendJson(response, 401, {
      error: 'Missing or invalid bearer token (EXOMEM_MCP_TOKEN).',
    });
    return;
  }

  const channel = parseChannelOrReject(request, response);

  if (channel === undefined) {
    return;
  }

  input.recordOutcome({
    channel,
    client: readClientLabel(request.headers[CLIENT_LABEL_HEADER_NAME]),
  });

  const body = await readBoundedBody(request, MCP_HTTP_MAX_REQUEST_BYTES);

  if (body === undefined) {
    sendJson(response, 413, jsonRpcError(-32600, `Request body exceeds ${MCP_HTTP_MAX_REQUEST_BYTES} bytes.`));
    return;
  }

  const parsedBody = parseJsonBody(body);

  if (parsedBody === undefined) {
    sendJson(response, 400, jsonRpcError(-32700, 'Parse error: request body is not valid JSON.'));
    return;
  }

  // The SDK dispatches every element of a legacy batch at once while the
  // link's concurrency limit counts one frame, so batches stay small.
  if (Array.isArray(parsedBody) && parsedBody.length > MCP_HTTP_MAX_BATCH_MESSAGES) {
    sendJson(response, 400, jsonRpcError(-32600, `JSON-RPC batches are limited to ${String(MCP_HTTP_MAX_BATCH_MESSAGES)} messages.`));
    return;
  }

  input.recordOutcome({
    rpcSummary: summarizeJsonRpc(parsedBody),
  });

  const services = await resolveChannelServices({
    dependencies,
    channel,
  });

  if (services instanceof Error) {
    sendJson(response, 500, jsonRpcError(-32603, services.message));
    return;
  }

  const extra: ExomemAuthExtra = {
    services,
    context: {
      channel,
      demo: dependencies.config.demo,
      policyApplied: dependencies.config.policyChannels.includes(channel),
      feedbackLogPath: dependencies.config.feedbackLogPath,
    },
  };

  (request as IncomingMessageWithAuth).auth = {
    token: 'exomem-local-bearer',
    clientId: `exomem-${channel}`,
    scopes: [],
    extra: { ...extra },
  };

  await input.mcpHandler(request, response, parsedBody);
};

const resolveChannelServices = async (input: {
  readonly dependencies: McpHttpListenerDependencies;
  readonly channel: QueryChannel;
}): Promise<ExomemQueryServices | Error> => {
  if (!input.dependencies.config.policyChannels.includes(input.channel)) {
    return input.dependencies.services;
  }

  try {
    return createExposureScopedQueryServices(input.dependencies.services, {
      policy: await input.dependencies.readExposurePolicy(),
      channel: input.channel,
    });
  } catch (error) {
    return new Error(
      `Remote exposure policy could not be read, so policy-scoped requests are refused: ${error instanceof Error ? error.message : String(error)}`
    );
  }
};

const parseChannelOrReject = (
  request: IncomingMessage,
  response: ServerResponse,
): QueryChannel | undefined => {
  const header = request.headers[CHANNEL_HEADER_NAME];

  try {
    return parseChannelHeader(Array.isArray(header) ? header[0] : header);
  } catch (error) {
    sendJson(response, 400, {
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
};

export const startMcpHttpServer = async (): Promise<{
  readonly server: Server;
  readonly close: () => Promise<void>;
}> => {
  const config = readMcpHttpConfig();
  const prisma = new PrismaClient();

  await prisma.$connect();

  const serverVersion = readPackageVersion();
  const services = createExomemQueryServices({
    prisma,
    serverVersion,
  });
  const readPolicy = createRemoteExposurePolicyReader(config.exposurePolicyPath);
  const app = createMcpHttpApp({
    services,
    config,
    readExposurePolicy: () => inheritTelegramCollectionVisibility(prisma, readPolicy()),
    serverVersion,
    log: (line) => process.stderr.write(`${line}\n`),
  });
  const server = createServer(app.handleRequest);

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(config.port, config.host, () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  process.stderr.write(
    `[exomem-mcp-http] listening on http://${formatHostForUrl(config.host)}:${config.port}/mcp (tool contract v${TOOL_CONTRACT_VERSION}, policy channels: ${config.policyChannels.join(',') || 'none'}${config.demo ? ', demo workspace' : ''})\n`,
  );

  const close = async (): Promise<void> => {
    await new Promise<void>((resolveClose) => {
      server.close(() => {
        resolveClose();
      });
    });
    await app.close();
    await prisma.$disconnect();
  };

  return {
    server,
    close,
  };
};

const digestToken = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest();

const hasValidBearerToken = (header: string | undefined, expectedDigest: Buffer): boolean => {
  const match = /^Bearer\s+(\S+)\s*$/iu.exec(header ?? '');

  if (match === null) {
    return false;
  }

  return timingSafeEqual(digestToken(match[1]), expectedDigest);
};

const readBoundedBody = async (
  request: IncomingMessage,
  maxBytes: number,
): Promise<string | undefined> => {
  const declaredLength = Number(request.headers['content-length'] ?? '0');

  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    request.resume();
    return undefined;
  }

  const chunks = await collectChunks(request, maxBytes);

  return chunks === undefined ? undefined : Buffer.concat(chunks).toString('utf8');
};

const collectChunks = (
  request: IncomingMessage,
  maxBytes: number,
): Promise<readonly Buffer[] | undefined> =>
  new Promise((resolveChunks, rejectChunks) => {
    // Mutated by the stream callbacks below; the collected list is local to this read.
    const mutatingState = {
      chunks: [] as Buffer[],
      size: 0,
      overflow: false,
    };

    request.on('data', (chunk: Buffer) => {
      if (mutatingState.overflow) {
        return;
      }

      mutatingState.size += chunk.length;

      if (mutatingState.size > maxBytes) {
        mutatingState.overflow = true;
        mutatingState.chunks = [];
        return;
      }

      mutatingState.chunks.push(chunk);
    });
    request.on('end', () => {
      resolveChunks(mutatingState.overflow ? undefined : mutatingState.chunks);
    });
    request.on('error', rejectChunks);
  });

const parseJsonBody = (body: string): unknown => {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
};

const MAX_SUMMARIZED_MESSAGES = 5;

// Method and tool name only: arguments and results never reach the log.
export const summarizeJsonRpc = (body: unknown): string => {
  const messages = Array.isArray(body) ? body : [body];
  const summarized = messages
    .slice(0, MAX_SUMMARIZED_MESSAGES)
    .map((message) => {
      if (typeof message !== 'object' || message === null) {
        return 'invalid';
      }

      const method = (message as { readonly method?: unknown }).method;
      const params = (message as { readonly params?: unknown }).params;
      const toolName =
        method === 'tools/call' && typeof params === 'object' && params !== null
          ? (params as { readonly name?: unknown }).name
          : undefined;

      return typeof method !== 'string'
        ? 'response'
        : typeof toolName === 'string'
          ? `${logToken(method)}:${logToken(toolName)}`
          : logToken(method);
    })
    .join(',');

  return messages.length > MAX_SUMMARIZED_MESSAGES ? `${summarized},+${String(messages.length - MAX_SUMMARIZED_MESSAGES)}` : summarized;
};

const LOG_TOKEN_MAX_LENGTH = 64;

// Method and tool names come from the client: bounded and printable before
// they reach the access log.
const logToken = (value: string): string => value.slice(0, LOG_TOKEN_MAX_LENGTH).replace(/[^\x20-\x7e]/gu, '?');

const readClientLabel = (value: string | readonly string[] | undefined): string | undefined => {
  const raw = typeof value === 'string' ? value : value?.[0];
  const normalized = typeof raw === 'string' ? raw.replace(/[^a-z0-9_.-]/giu, '').slice(0, 32) : '';

  return normalized.length === 0 ? undefined : normalized;
};

const formatAccessLogLine = (input: {
  readonly request: IncomingMessage;
  readonly status: number;
  readonly durationMs: number;
  readonly outcome: RequestOutcome;
}): string =>
  [
    '[exomem-mcp-http]',
    input.request.method ?? '-',
    new URL(input.request.url ?? '/', 'http://localhost').pathname,
    `status=${input.status}`,
    `ms=${input.durationMs}`,
    input.outcome.channel === undefined ? undefined : `channel=${input.outcome.channel}`,
    input.outcome.client === undefined ? undefined : `client=${input.outcome.client}`,
    input.outcome.rpcSummary === undefined ? undefined : `rpc=${input.outcome.rpcSummary}`,
  ]
    .filter((part) => part !== undefined)
    .join(' ');

const sendJson = (response: ServerResponse, status: number, payload: unknown): void => {
  const body = JSON.stringify(payload);

  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Content-Length', Buffer.byteLength(body));
  response.end(body);
};

const jsonRpcError = (code: number, message: string): unknown => ({
  jsonrpc: '2.0',
  id: null,
  error: {
    code,
    message,
  },
});

const isLoopbackHost = (host: string): boolean => LOOPBACK_HOSTS.includes(host);

const isAllowedLoopbackHostHeader = (hostHeader: string | undefined): boolean => {
  if (hostHeader === undefined) {
    return false;
  }

  const hostname = hostHeader.startsWith('[')
    ? hostHeader.slice(0, hostHeader.indexOf(']') + 1)
    : hostHeader.split(':')[0];

  return ALLOWED_LOOPBACK_HOST_HEADERS.includes(hostname.toLowerCase());
};

const formatHostForUrl = (host: string): string => (host.includes(':') ? `[${host}]` : host);
