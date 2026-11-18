import WebSocket from 'ws';

import { createConcurrencyLimiter, QueueFullError } from './concurrency';
import { ForwardResult } from './forwarder';
import {
  decodeRelayToDeviceFrame,
  DeviceToRelayFrame,
  encodeFrame,
  HelloFrame,
  LINK_LIMITS,
  LINK_PROTOCOL_HEADER,
  LINK_PROTOCOL_VERSION,
  LinkRefusalCode,
  RelayToDeviceFrame,
  RequestFrame,
  WelcomeFrame,
} from './protocol';

export type LinkStopReason =
  | { readonly kind: 'stopped' }
  | { readonly kind: 'refused'; readonly code: LinkRefusalCode; readonly message: string };

export interface CompletedRequestSummary {
  readonly id: string;
  readonly status?: number;
  readonly failureCode?: string;
  readonly durationMs: number;
}

export interface LinkDaemonEvents {
  readonly onConnected?: (welcome: WelcomeFrame) => void;
  readonly onDisconnected?: (reason: string) => void;
  readonly onRequestCompleted?: (summary: CompletedRequestSummary) => void;
}

export interface LinkDaemonTiming {
  readonly pingIntervalMs: number;
  readonly idleTimeoutMs: number;
  readonly helloTimeoutMs: number;
  readonly backoffInitialMs: number;
  readonly backoffMaxMs: number;
}

export interface LinkDaemonOptions {
  readonly relayUrl: string;
  readonly deviceToken: string;
  readonly hello: Omit<HelloFrame, 'type' | 'protocolVersion' | 'maxConcurrentRequests'>;
  readonly forward: (frame: RequestFrame) => Promise<ForwardResult>;
  readonly maxConcurrentRequests: number;
  readonly maxQueuedRequests?: number;
  readonly timing?: Partial<LinkDaemonTiming>;
  readonly log: (line: string) => void;
  readonly events?: LinkDaemonEvents;
  readonly random?: () => number;
}

export interface LinkDaemonHandle {
  readonly done: Promise<LinkStopReason>;
  readonly stop: () => Promise<LinkStopReason>;
}

type ConnectionOutcome =
  | { readonly kind: 'closed'; readonly welcomed: boolean; readonly reason: string }
  | { readonly kind: 'refused'; readonly code: LinkRefusalCode; readonly message: string };

export const DEFAULT_LINK_DAEMON_TIMING: LinkDaemonTiming = {
  pingIntervalMs: LINK_LIMITS.pingIntervalMs,
  idleTimeoutMs: LINK_LIMITS.idleTimeoutMs,
  helloTimeoutMs: LINK_LIMITS.helloTimeoutMs,
  backoffInitialMs: 1_000,
  backoffMaxMs: 60_000,
};

const DEFAULT_MAX_QUEUED_REQUESTS = 64;
const HTTP_STATUS_REFUSALS: Readonly<Partial<Record<number, LinkRefusalCode>>> = {
  401: 'unauthorized',
  403: 'unauthorized',
  426: 'update_required',
};

// Equal-jitter exponential backoff: half the capped delay is fixed, half random.
export const computeReconnectDelay = (attempt: number, timing: LinkDaemonTiming, random: () => number): number => {
  const capped = Math.min(timing.backoffMaxMs, timing.backoffInitialMs * 2 ** attempt);

  return Math.round(capped / 2 + random() * (capped / 2));
};

export const startLinkDaemon = (options: LinkDaemonOptions): LinkDaemonHandle => {
  const timing: LinkDaemonTiming = { ...DEFAULT_LINK_DAEMON_TIMING, ...options.timing };
  const random = options.random ?? Math.random;
  const limiter = createConcurrencyLimiter(
    options.maxConcurrentRequests,
    options.maxQueuedRequests ?? DEFAULT_MAX_QUEUED_REQUESTS,
  );
  // mutating: daemon lifecycle (current socket, pending reconnect timer, stop flag).
  const mutatingLifecycle: {
    stopRequested: boolean;
    socket?: WebSocket;
    reconnectTimer?: NodeJS.Timeout;
    resolveDone?: (reason: LinkStopReason) => void;
  } = { stopRequested: false };
  const done = new Promise<LinkStopReason>((resolveDone) => {
    mutatingLifecycle.resolveDone = resolveDone;
  });

  const finish = (reason: LinkStopReason): void => {
    mutatingLifecycle.resolveDone?.(reason);
  };

  const connectOnce = (): Promise<ConnectionOutcome> =>
    new Promise<ConnectionOutcome>((resolveOutcome) => {
      const socket = new WebSocket(options.relayUrl, {
        headers: {
          authorization: `Bearer ${options.deviceToken}`,
          [LINK_PROTOCOL_HEADER]: String(LINK_PROTOCOL_VERSION),
        },
        maxPayload: LINK_LIMITS.maxFrameBytes,
        handshakeTimeout: timing.helloTimeoutMs,
        followRedirects: false,
      });
      // mutating: per-connection state shared by the socket event handlers.
      const mutatingConnection: {
        welcomed: boolean;
        lastMessageAt: number;
        closeReason: string;
        refusal?: { readonly code: LinkRefusalCode; readonly message: string };
      } = { welcomed: false, lastMessageAt: Date.now(), closeReason: 'connection closed' };

      mutatingLifecycle.socket = socket;

      const send = (frame: DeviceToRelayFrame): void => {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(encodeFrame(frame));
        }
      };

      const terminate = (reason: string): void => {
        mutatingConnection.closeReason = reason;
        socket.terminate();
      };

      const helloTimer = setTimeout(() => {
        if (!mutatingConnection.welcomed) {
          terminate(`no welcome within ${String(timing.helloTimeoutMs)} ms`);
        }
      }, timing.helloTimeoutMs);
      const heartbeat = setInterval(() => {
        if (Date.now() - mutatingConnection.lastMessageAt > timing.idleTimeoutMs) {
          terminate(`relay silent for more than ${String(timing.idleTimeoutMs)} ms`);
          return;
        }

        if (mutatingConnection.welcomed) {
          send({ type: 'ping', sentAt: Date.now() });
        }
      }, timing.pingIntervalMs);

      // JSON escaping can push a body that is within the body limit past the
      // wire limit; the relay would then drop the frame and the connection.
      const fitToWire = (result: ForwardResult, requestId: string): ForwardResult =>
        Buffer.byteLength(encodeFrame(result), 'utf8') <= LINK_LIMITS.maxFrameBytes
          ? result
          : { type: 'failure', id: requestId, code: 'response_too_large', message: 'The answer from this device is too large to relay.' };

      const handleRequest = (frame: RequestFrame): void => {
        const startedAt = Date.now();

        void limiter
          .run(() => options.forward(frame))
          .catch((error: unknown): ForwardResult => ({
            type: 'failure',
            id: frame.id,
            code: error instanceof QueueFullError ? 'device_busy' : 'local_server_unreachable',
            message: error instanceof QueueFullError ? error.message : 'Forwarding failed on the device.',
          }))
          .then((forwarded) => {
            const result = fitToWire(forwarded, frame.id);

            send(result);
            const summary: CompletedRequestSummary =
              result.type === 'response'
                ? { id: frame.id, status: result.status, durationMs: Date.now() - startedAt }
                : { id: frame.id, failureCode: result.code, durationMs: Date.now() - startedAt };

            options.log(
              `request id=${summary.id} ${summary.status === undefined ? `failure=${summary.failureCode ?? 'unknown'}` : `status=${String(summary.status)}`} ms=${String(summary.durationMs)}`,
            );
            options.events?.onRequestCompleted?.(summary);
          });
      };

      const handleFrame = (frame: RelayToDeviceFrame): void => {
        switch (frame.type) {
          case 'welcome':
            mutatingConnection.welcomed = true;
            clearTimeout(helloTimer);
            options.log(`connected device=${frame.deviceId} relay=${options.relayUrl}`);
            options.events?.onConnected?.(frame);
            return;
          case 'refuse':
            mutatingConnection.refusal = { code: frame.code, message: frame.message };
            socket.close(1000, 'refused');
            return;
          case 'request':
            if (!mutatingConnection.welcomed) {
              terminate('request before welcome');
              return;
            }

            handleRequest(frame);
            return;
          case 'ping':
            send({ type: 'pong', sentAt: frame.sentAt });
            return;
          case 'pong':
            return;
        }
      };

      socket.on('open', () => {
        send({
          type: 'hello',
          protocolVersion: LINK_PROTOCOL_VERSION,
          maxConcurrentRequests: options.maxConcurrentRequests,
          ...options.hello,
        });
      });

      socket.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
        mutatingConnection.lastMessageAt = Date.now();

        if (isBinary) {
          options.log('dropping binary frame from relay');
          return;
        }

        try {
          handleFrame(decodeRelayToDeviceFrame(rawDataToString(data)));
        } catch (error) {
          options.log(`dropping invalid frame from relay: ${error instanceof Error ? error.message : String(error)}`);
        }
      });

      socket.on('error', (error: Error) => {
        const statusMatch = /Unexpected server response: (\d{3})/u.exec(error.message);
        const refusalCode = statusMatch === null ? undefined : HTTP_STATUS_REFUSALS[Number(statusMatch[1])];

        if (refusalCode !== undefined) {
          mutatingConnection.refusal = { code: refusalCode, message: `The relay answered HTTP ${statusMatch?.[1] ?? ''}.` };
        }

        mutatingConnection.closeReason = error.message;
      });

      socket.on('close', (code: number) => {
        clearTimeout(helloTimer);
        clearInterval(heartbeat);
        mutatingLifecycle.socket = undefined;

        resolveOutcome(
          mutatingConnection.refusal === undefined
            ? {
                kind: 'closed',
                welcomed: mutatingConnection.welcomed,
                reason: `${mutatingConnection.closeReason} (code ${String(code)})`,
              }
            : { kind: 'refused', ...mutatingConnection.refusal },
        );
      });
    });

  const scheduleConnect = (attempt: number): void => {
    void connectOnce().then((outcome) => {
      if (outcome.kind === 'refused') {
        options.log(`relay refused this device: ${outcome.code} — ${outcome.message}`);
        options.events?.onDisconnected?.(outcome.code);
        finish(outcome);
        return;
      }

      options.events?.onDisconnected?.(outcome.reason);

      if (mutatingLifecycle.stopRequested) {
        finish({ kind: 'stopped' });
        return;
      }

      const nextAttempt = outcome.welcomed ? 0 : attempt + 1;
      const delay = computeReconnectDelay(nextAttempt, timing, random);

      options.log(`disconnected: ${outcome.reason}; reconnecting in ${String(delay)} ms`);
      mutatingLifecycle.reconnectTimer = setTimeout(() => {
        mutatingLifecycle.reconnectTimer = undefined;

        if (mutatingLifecycle.stopRequested) {
          finish({ kind: 'stopped' });
          return;
        }

        scheduleConnect(nextAttempt);
      }, delay);
    });
  };

  scheduleConnect(0);

  return {
    done,
    stop: async () => {
      mutatingLifecycle.stopRequested = true;

      if (mutatingLifecycle.reconnectTimer !== undefined) {
        clearTimeout(mutatingLifecycle.reconnectTimer);
        finish({ kind: 'stopped' });
      }

      mutatingLifecycle.socket?.close(1000, 'daemon stopping');

      return done;
    },
  };
};

const rawDataToString = (data: WebSocket.RawData): string =>
  Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data as ArrayBuffer).toString('utf8');
