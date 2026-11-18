import { IncomingHttpHeaders } from 'node:http';
import { AddressInfo } from 'node:net';

import WebSocket, { WebSocketServer } from 'ws';

import {
  decodeDeviceToRelayFrame,
  DeviceToRelayFrame,
  encodeFrame,
  RelayToDeviceFrame,
} from '../../link/protocol';

export interface AsyncQueue<T> {
  readonly push: (value: T) => void;
  readonly next: (timeoutMs?: number) => Promise<T>;
  readonly size: () => number;
}

export const createAsyncQueue = <T>(label: string): AsyncQueue<T> => {
  // mutating: test-only producer/consumer queue.
  const mutatingValues: T[] = [];
  const mutatingWaiters: ((value: T) => void)[] = [];

  return {
    push: (value) => {
      const waiter = mutatingWaiters.shift();

      if (waiter === undefined) {
        mutatingValues.push(value);
      } else {
        waiter(value);
      }
    },
    next: (timeoutMs = 5_000) => {
      if (mutatingValues.length > 0) {
        return Promise.resolve(mutatingValues.shift() as T);
      }

      return new Promise<T>((resolveValue, rejectValue) => {
        const timer = setTimeout(() => {
          rejectValue(new Error(`Timed out after ${String(timeoutMs)} ms waiting for ${label}.`));
        }, timeoutMs);

        mutatingWaiters.push((value) => {
          clearTimeout(timer);
          resolveValue(value);
        });
      });
    },
    size: () => mutatingValues.length,
  };
};

export interface FakeRelayConnection {
  readonly headers: IncomingHttpHeaders;
  readonly frames: AsyncQueue<DeviceToRelayFrame>;
  readonly send: (frame: RelayToDeviceFrame) => void;
  readonly terminate: () => void;
  readonly closed: Promise<void>;
}

export interface FakeRelay {
  readonly url: string;
  readonly connections: AsyncQueue<FakeRelayConnection>;
  readonly close: () => Promise<void>;
}

export const startFakeRelay = async (options: { readonly rejectUpgradeWithStatus?: number } = {}): Promise<FakeRelay> => {
  const server = new WebSocketServer({
    host: '127.0.0.1',
    port: 0,
    path: '/link',
    verifyClient:
      options.rejectUpgradeWithStatus === undefined
        ? undefined
        : (_info, callback) => {
            callback(false, options.rejectUpgradeWithStatus);
          },
  });
  const connections = createAsyncQueue<FakeRelayConnection>('a relay connection');

  await new Promise<void>((resolveListening) => {
    server.once('listening', resolveListening);
  });

  server.on('connection', (socket: WebSocket, request) => {
    const frames = createAsyncQueue<DeviceToRelayFrame>('a device frame');
    const closed = new Promise<void>((resolveClosed) => {
      socket.once('close', () => {
        resolveClosed();
      });
    });

    socket.on('message', (data: WebSocket.RawData) => {
      frames.push(decodeDeviceToRelayFrame((data as Buffer).toString('utf8')));
    });
    connections.push({
      headers: request.headers,
      frames,
      send: (frame) => {
        socket.send(encodeFrame(frame));
      },
      terminate: () => {
        socket.terminate();
      },
      closed,
    });
  });

  const address = server.address() as AddressInfo;

  return {
    url: `ws://127.0.0.1:${String(address.port)}/link`,
    connections,
    close: async () => {
      server.clients.forEach((client) => {
        client.terminate();
      });
      await new Promise<void>((resolveClose) => {
        server.close(() => {
          resolveClose();
        });
      });
    },
  };
};
