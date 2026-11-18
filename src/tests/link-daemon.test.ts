import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { LocalServerTarget } from '../link/config';
import { LinkDaemonHandle, startLinkDaemon } from '../link/daemon';
import { forwardToLocalServer } from '../link/forwarder';
import { LINK_LIMITS, RequestFrame } from '../link/protocol';
import { TOOL_CONTRACT_VERSION } from '../mcp/contract';
import { createMcpHttpApp } from '../mcp/http-server';
import { EMPTY_REMOTE_EXPOSURE_POLICY } from '../query/exposure-policy';

import { createMcpStubServices } from './fixtures/mcp/mcp-stub-services';
import { FakeRelay, FakeRelayConnection, startFakeRelay } from './support/fake-relay';

const LOCAL_TOKEN = 'local-token-0123456789abcdefghijklmnopqrstuvwxyz';
const DEVICE_TOKEN = 'device-token-0123456789abcdefghijklmnopqrstuvwxyz';
const FAST_TIMING = { backoffInitialMs: 10, backoffMaxMs: 40, pingIntervalMs: 1_000, idleTimeoutMs: 5_000, helloTimeoutMs: 2_000 };

interface LocalServer {
  readonly target: LocalServerTarget;
  readonly close: () => Promise<void>;
}

const listen = async (server: Server): Promise<string> => {
  await new Promise<void>((resolveListen) => {
    server.listen(0, '127.0.0.1', () => {
      resolveListen();
    });
  });

  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
};

const closeServer = (server: Server): Promise<void> =>
  new Promise((resolveClose) => {
    server.closeAllConnections();
    server.close(() => {
      resolveClose();
    });
  });

const toTarget = (origin: string): LocalServerTarget => ({
  mcpUrl: `${origin}/mcp`,
  healthUrl: `${origin}/healthz`,
  token: LOCAL_TOKEN,
});

const startRealLocalServer = async (logLines: string[]): Promise<LocalServer> => {
  const directory = mkdtempSync(join(tmpdir(), 'exomem-link-local-'));
  const app = createMcpHttpApp({
    services: createMcpStubServices(),
    config: {
      host: '127.0.0.1',
      port: 0,
      token: LOCAL_TOKEN,
      policyChannels: ['relay'],
      demo: false,
      exposurePolicyPath: join(directory, 'remote-exposure.json'),
      feedbackLogPath: join(directory, 'dogfooding-log.md'),
    },
    readExposurePolicy: () => EMPTY_REMOTE_EXPOSURE_POLICY,
    serverVersion: '0.1.0-test',
    log: (line) => {
      logLines.push(line);
    },
  });
  const server = createServer(app.handleRequest);
  const origin = await listen(server);

  return {
    target: toTarget(origin),
    close: async () => {
      await closeServer(server);
      await app.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
};

const startScriptedLocalServer = async (
  handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<LocalServer> => {
  const server = createServer(handler);
  const origin = await listen(server);

  return { target: toTarget(origin), close: () => closeServer(server) };
};

const startDaemon = (input: {
  readonly relay: FakeRelay;
  readonly target: LocalServerTarget;
  readonly logLines: string[];
  readonly maxConcurrentRequests?: number;
  readonly timeoutMs?: number;
}): LinkDaemonHandle =>
  startLinkDaemon({
    relayUrl: input.relay.url,
    deviceToken: DEVICE_TOKEN,
    hello: { toolContractVersion: TOOL_CONTRACT_VERSION, serverVersion: '0.1.0-test', deviceName: 'test-device', demo: false },
    forward: (frame) => forwardToLocalServer(frame, { target: input.target, timeoutMs: input.timeoutMs ?? 5_000 }),
    maxConcurrentRequests: input.maxConcurrentRequests ?? 4,
    timing: FAST_TIMING,
    random: () => 0,
    log: (line) => {
      input.logLines.push(line);
    },
  });

const welcome = async (connection: FakeRelayConnection): Promise<void> => {
  const hello = await connection.frames.next();

  assert.equal(hello.type, 'hello');
  connection.send({ type: 'welcome', protocolVersion: 1, deviceId: 'device-1', accountLabel: 'sam@example.com' });
};

const toolsListRequest = (id: string): RequestFrame => ({
  type: 'request',
  id,
  headers: {
    accept: 'application/json, text/event-stream',
    'content-type': 'application/json',
    'mcp-protocol-version': '2025-06-18',
    authorization: 'Bearer relay-credential-must-not-reach-the-device-server',
    cookie: 'session=relay-cookie',
  },
  body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} }),
});

const plainRequest = (id: string): RequestFrame => ({
  type: 'request',
  id,
  headers: { 'content-type': 'application/json' },
  body: '{"jsonrpc":"2.0","id":1,"method":"ping"}',
});

void test('the daemon says hello and forwards a relayed tools/list to the local server on the relay channel', async () => {
  const relay = await startFakeRelay();
  const localLog: string[] = [];
  const daemonLog: string[] = [];
  const local = await startRealLocalServer(localLog);
  const daemon = startDaemon({ relay, target: local.target, logLines: daemonLog });

  try {
    const connection = await relay.connections.next();

    assert.equal(connection.headers.authorization, `Bearer ${DEVICE_TOKEN}`);
    assert.equal(connection.headers['x-exomem-link-protocol'], '1');

    const hello = await connection.frames.next();

    assert.deepEqual(hello, {
      type: 'hello',
      protocolVersion: 1,
      maxConcurrentRequests: 4,
      toolContractVersion: TOOL_CONTRACT_VERSION,
      serverVersion: '0.1.0-test',
      deviceName: 'test-device',
      demo: false,
    });

    connection.send({ type: 'welcome', protocolVersion: 1, deviceId: 'device-1' });
    connection.send(toolsListRequest('r1'));

    const response = await connection.frames.next();

    assert.equal(response.type, 'response');
    assert.equal(response.id, 'r1');
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'] ?? '', /text\/event-stream|application\/json/u);
    assert.match(response.body, /"name":"search"/u);
    assert.ok(localLog.some((line) => line.includes('channel=relay') && line.includes('client=link')), localLog.join('\n'));

    connection.send({ type: 'ping', sentAt: 42 });
    assert.deepEqual(await connection.frames.next(), { type: 'pong', sentAt: 42 });

    assert.ok(daemonLog.some((line) => line.startsWith('request id=r1 status=200')), daemonLog.join('\n'));
    assert.ok(daemonLog.every((line) => !line.includes('tools/list') && !line.includes('"jsonrpc"')), daemonLog.join('\n'));
  } finally {
    await daemon.stop();
    await local.close();
    await relay.close();
  }
});

void test('the daemon reconnects after the relay drops the socket', async () => {
  const relay = await startFakeRelay();
  const daemonLog: string[] = [];
  const local = await startScriptedLocalServer((_request, response) => {
    response.end('{}');
  });
  const daemon = startDaemon({ relay, target: local.target, logLines: daemonLog });

  try {
    const first = await relay.connections.next();

    await welcome(first);
    first.terminate();

    const second = await relay.connections.next();

    await welcome(second);
    assert.ok(daemonLog.some((line) => line.startsWith('disconnected:')), daemonLog.join('\n'));
  } finally {
    await daemon.stop();
    await local.close();
    await relay.close();
  }
});

void test('a refusal stops the daemon without reconnecting', async () => {
  const relay = await startFakeRelay();
  const local = await startScriptedLocalServer((_request, response) => {
    response.end('{}');
  });
  const daemon = startDaemon({ relay, target: local.target, logLines: [] });

  try {
    const connection = await relay.connections.next();

    await connection.frames.next();
    connection.send({ type: 'refuse', code: 'update_required', message: 'Tool contract 1 is no longer supported.' });

    assert.deepEqual(await daemon.done, {
      kind: 'refused',
      code: 'update_required',
      message: 'Tool contract 1 is no longer supported.',
    });
    await assert.rejects(relay.connections.next(150), /Timed out/u);
  } finally {
    await local.close();
    await relay.close();
  }
});

void test('an HTTP 401 on the upgrade counts as an unauthorized refusal', async () => {
  const relay = await startFakeRelay({ rejectUpgradeWithStatus: 401 });
  const local = await startScriptedLocalServer((_request, response) => {
    response.end('{}');
  });
  const daemon = startDaemon({ relay, target: local.target, logLines: [] });

  try {
    const reason = await daemon.done;

    assert.equal(reason.kind, 'refused');
    assert.equal(reason.code, 'unauthorized');
  } finally {
    await local.close();
    await relay.close();
  }
});

void test('slow local answers become timeout failures and unreachable servers are reported', async () => {
  const relay = await startFakeRelay();
  const hanging = await startScriptedLocalServer(() => undefined);
  const daemon = startDaemon({ relay, target: hanging.target, logLines: [], timeoutMs: 100 });

  try {
    const connection = await relay.connections.next();

    await welcome(connection);
    connection.send(plainRequest('slow'));

    const failure = await connection.frames.next();

    assert.equal(failure.type, 'failure');
    assert.equal(failure.code, 'local_timeout');
  } finally {
    await daemon.stop();
    await hanging.close();
  }

  const unreachable = await forwardToLocalServer(plainRequest('down'), {
    target: toTarget('http://127.0.0.1:9'),
    timeoutMs: 1_000,
  });

  assert.equal(unreachable.type, 'failure');
  assert.equal(unreachable.code, 'local_server_unreachable');
  await relay.close();
});

void test('forwarding never exceeds the configured concurrency', async () => {
  const relay = await startFakeRelay();
  // mutating: in-flight counter observed by the scripted local server.
  const mutatingLoad = { inFlight: 0, maxInFlight: 0 };
  const local = await startScriptedLocalServer((_request, response) => {
    mutatingLoad.inFlight += 1;
    mutatingLoad.maxInFlight = Math.max(mutatingLoad.maxInFlight, mutatingLoad.inFlight);
    setTimeout(() => {
      mutatingLoad.inFlight -= 1;
      response.setHeader('content-type', 'application/json');
      response.end('{"jsonrpc":"2.0","id":1,"result":{}}');
    }, 40);
  });
  const daemon = startDaemon({ relay, target: local.target, logLines: [], maxConcurrentRequests: 2 });

  try {
    const connection = await relay.connections.next();

    await welcome(connection);
    ['a', 'b', 'c', 'd', 'e', 'f'].forEach((id) => {
      connection.send(plainRequest(id));
    });

    const responses = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map(() => connection.frames.next()));

    assert.deepEqual(responses.map((frame) => frame.type), Array<string>(6).fill('response'));
    assert.equal(mutatingLoad.maxInFlight, 2);
  } finally {
    await daemon.stop();
    await local.close();
    await relay.close();
  }
});

void test('an answer that encodes past the wire limit becomes a response_too_large failure', async () => {
  const relay = await startFakeRelay();
  const quotes = await startScriptedLocalServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('"'.repeat(LINK_LIMITS.maxResponseBodyBytes - 1));
  });
  const daemon = startDaemon({ relay, target: quotes.target, logLines: [] });

  try {
    const connection = await relay.connections.next();

    await welcome(connection);
    connection.send(plainRequest('big'));

    const failure = await connection.frames.next();

    assert.equal(failure.type, 'failure');
    assert.equal(failure.code, 'response_too_large');
  } finally {
    await daemon.stop();
    await quotes.close();
    await relay.close();
  }
});

void test('a request before welcome ends the connection without reaching the local server', async () => {
  const relay = await startFakeRelay();
  // mutating: requests that reached the local server.
  const mutatingHits = { count: 0 };
  const local = await startScriptedLocalServer((_request, response) => {
    mutatingHits.count += 1;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{}');
  });
  const daemon = startDaemon({ relay, target: local.target, logLines: [] });

  try {
    const connection = await relay.connections.next();

    assert.equal((await connection.frames.next()).type, 'hello');
    connection.send(plainRequest('early'));
    await connection.closed;
    assert.equal(mutatingHits.count, 0);
  } finally {
    await daemon.stop();
    await local.close();
    await relay.close();
  }
});
