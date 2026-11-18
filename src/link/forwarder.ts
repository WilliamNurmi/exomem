import { LocalServerTarget } from './config';
import {
  FailureFrame,
  isForwardedRequestHeader,
  isForwardedResponseHeader,
  LINK_LIMITS,
  LinkFailureCode,
  pickForwardedHeaders,
  RequestFrame,
  ResponseFrame,
} from './protocol';

export const RELAY_CHANNEL_HEADERS = {
  'x-exomem-channel': 'relay',
  'x-exomem-client': 'link',
} as const;

export interface ForwardOptions {
  readonly target: LocalServerTarget;
  readonly timeoutMs: number;
  readonly fetchImplementation?: typeof fetch;
}

export type ForwardResult = ResponseFrame | FailureFrame;

// Replays one relayed MCP POST against the local HTTP server. The local bearer
// token and the relay channel marker are added here; the relay never sees the
// local token and cannot choose the channel.
export const forwardToLocalServer = async (
  frame: RequestFrame,
  options: ForwardOptions,
): Promise<ForwardResult> => {
  if (Buffer.byteLength(frame.body, 'utf8') > LINK_LIMITS.maxRequestBodyBytes) {
    return failure(frame.id, 'request_too_large', `Request body exceeds ${String(LINK_LIMITS.maxRequestBodyBytes)} bytes.`);
  }

  const fetchImplementation = options.fetchImplementation ?? fetch;

  try {
    const response = await fetchImplementation(options.target.mcpUrl, {
      method: 'POST',
      headers: {
        ...pickForwardedHeaders(frame.headers, isForwardedRequestHeader),
        ...RELAY_CHANNEL_HEADERS,
        authorization: `Bearer ${options.target.token}`,
      },
      body: frame.body,
      signal: AbortSignal.timeout(options.timeoutMs),
      redirect: 'error',
    });
    const declaredLength = Number(response.headers.get('content-length') ?? '0');

    if (declaredLength > LINK_LIMITS.maxResponseBodyBytes) {
      await response.body?.cancel();
      return responseTooLarge(frame.id);
    }

    const body = await response.text();

    if (Buffer.byteLength(body, 'utf8') > LINK_LIMITS.maxResponseBodyBytes) {
      return responseTooLarge(frame.id);
    }

    return {
      type: 'response',
      id: frame.id,
      status: response.status,
      headers: pickForwardedHeaders(Object.fromEntries(response.headers.entries()), isForwardedResponseHeader),
      body,
    };
  } catch (error) {
    return isTimeoutError(error)
      ? failure(frame.id, 'local_timeout', `The local Exomem server did not answer within ${String(options.timeoutMs)} ms.`)
      : failure(frame.id, 'local_server_unreachable', 'The local Exomem server is not reachable.');
  }
};

const failure = (id: string, code: LinkFailureCode, message: string): FailureFrame => ({
  type: 'failure',
  id,
  code,
  message,
});

const responseTooLarge = (id: string): FailureFrame =>
  failure(id, 'response_too_large', `The local response exceeds ${String(LINK_LIMITS.maxResponseBodyBytes)} bytes.`);

const isTimeoutError = (error: unknown): boolean =>
  error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
