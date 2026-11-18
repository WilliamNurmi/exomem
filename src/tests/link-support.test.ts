import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { REPOSITORY_ROOT } from '../config/repository-paths';
import { readLinkConfig } from '../link/config';
import { computeReconnectDelay, DEFAULT_LINK_DAEMON_TIMING } from '../link/daemon';
import { waitForPairingApproval } from '../link/pairing';
import {
  decodeDeviceToRelayFrame,
  decodeRelayToDeviceFrame,
  isForwardedRequestHeader,
  LINK_LIMITS,
  pickForwardedHeaders,
} from '../link/protocol';
import { describeLocalOnlyScope, refuseWhenAnotherDaemonRuns, runLink } from '../link/runner';
import { buildLaunchAgentPlist, buildSystemdUnit, resolveServiceTarget } from '../link/service';
import { LinkState, LinkStatus, readLinkState, writeLinkState, writeLinkStatus } from '../link/state';

const TOKEN = 'a'.repeat(40);

const PAIRED_STATE: LinkState = {
  version: 1,
  deviceId: 'device-1',
  deviceToken: TOKEN,
  deviceName: 'laptop',
  accountLabel: 'sam@example.com',
  relayUrl: 'wss://mcp.exomem.io/link',
  pairedAt: '2026-11-01T00:00:00.000Z',
  demo: false,
};

void test('protocol frames are validated strictly and bounded in size', () => {
  assert.deepEqual(decodeRelayToDeviceFrame('{"type":"ping","sentAt":1}'), { type: 'ping', sentAt: 1 });
  assert.throws(() => decodeRelayToDeviceFrame('{"type":"hello","protocolVersion":1}'), /Invalid relay-to-device frame/u);
  assert.throws(() => decodeDeviceToRelayFrame('{"type":"welcome","protocolVersion":1,"deviceId":"x"}'), /Invalid device-to-relay frame/u);
  assert.throws(
    () => decodeRelayToDeviceFrame(JSON.stringify({ type: 'request', id: 'x', headers: {}, body: 'x'.repeat(LINK_LIMITS.maxFrameBytes) })),
    /exceeds/u,
  );
  assert.throws(() => decodeRelayToDeviceFrame('{"type":"ping","sentAt":1,"extra":true}'), /Invalid/u);
});

void test('only MCP transport headers cross the link', () => {
  assert.deepEqual(
    pickForwardedHeaders(
      {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'MCP-Protocol-Version': '2025-06-18',
        Authorization: 'Bearer relay',
        Cookie: 'a=b',
        'X-Forwarded-For': '1.2.3.4',
        'x-exomem-channel': 'direct',
      },
      isForwardedRequestHeader,
    ),
    { accept: 'application/json', 'content-type': 'application/json', 'mcp-protocol-version': '2025-06-18' },
  );
});

void test('reconnect delays grow exponentially with jitter and stay capped', () => {
  const timing = DEFAULT_LINK_DAEMON_TIMING;

  assert.equal(computeReconnectDelay(0, timing, () => 0), 500);
  assert.equal(computeReconnectDelay(0, timing, () => 1), 1_000);
  assert.equal(computeReconnectDelay(3, timing, () => 1), 8_000);
  assert.equal(computeReconnectDelay(20, timing, () => 1), 60_000);
  assert.equal(computeReconnectDelay(20, timing, () => 0), 30_000);
});

void test('pairing polls until approval and widens the interval on slow_down', async () => {
  const answers = [{ status: 'pending' }, { status: 'slow_down' }, { status: 'approved', deviceId: 'device-1', deviceToken: 'd'.repeat(40), accountLabel: 'sam@example.com', relayUrl: 'wss://mcp.exomem.io/link' }];
  // mutating: recorded calls of the fake fetch and sleep.
  const mutatingCalls: { readonly sleeps: number[]; readonly urls: string[] } = { sleeps: [], urls: [] };
  const fakeFetch: typeof fetch = (input) => {
    mutatingCalls.urls.push(String(input));
    return Promise.resolve(new Response(JSON.stringify(answers[mutatingCalls.urls.length - 1])));
  };

  const outcome = await waitForPairingApproval(
    { pairingBaseUrl: 'https://exomem.io', fetchImplementation: fakeFetch },
    {
      deviceCode: 'c'.repeat(32),
      userCode: 'ABCD-EFGH',
      verificationUri: 'https://exomem.io/link',
      verificationUriComplete: 'https://exomem.io/link?code=ABCD-EFGH',
      expiresInSeconds: 600,
      intervalSeconds: 5,
    },
    {
      sleep: (milliseconds) => {
        mutatingCalls.sleeps.push(milliseconds);
        return Promise.resolve();
      },
      now: () => 0,
    },
  );

  assert.equal(outcome.kind, 'approved');
  assert.deepEqual(mutatingCalls.sleeps, [5_000, 5_000, 10_000]);
  assert.ok(mutatingCalls.urls.every((url) => url === 'https://exomem.io/link/pair/poll'));
});

void test('service files keep the daemon alive only after failures and carry the env file', () => {
  const demoTarget = resolveServiceTarget({ platform: 'launchd', envFile: '.env.demo', homeDirectory: '/Users/sam' });
  const plist = buildLaunchAgentPlist(demoTarget.name, {
    repositoryRoot: '/Users/sam/Code/exomem',
    nodePath: '/Users/sam/.local/node/bin/node',
    envFile: '.env.demo',
    logPath: '/Users/sam/Code/exomem/local/logs/io.exomem.link.demo.log',
  });

  assert.equal(demoTarget.name, 'io.exomem.link.demo');
  assert.equal(demoTarget.filePath, '/Users/sam/Library/LaunchAgents/io.exomem.link.demo.plist');
  assert.match(plist, /<key>SuccessfulExit<\/key>\s*<false\/>/u);
  assert.match(plist, /<key>EXOMEM_ENV_FILE<\/key>\s*<string>\.env\.demo<\/string>/u);
  assert.match(plist, /<string>\/Users\/sam\/Code\/exomem\/dx<\/string>\s*<string>ts-node<\/string>\s*<string>src\/scripts\/link\.ts<\/string>\s*<string>start<\/string>/u);

  const unitTarget = resolveServiceTarget({ platform: 'systemd', homeDirectory: '/home/sam' });
  const unit = buildSystemdUnit({
    repositoryRoot: '/home/sam/exomem',
    nodePath: '/usr/bin/node',
    logPath: '/home/sam/exomem/local/logs/exomem-link.log',
  });

  assert.equal(unitTarget.filePath, '/home/sam/.config/systemd/user/exomem-link.service');
  assert.match(unit, /^Restart=on-failure$/mu);
  assert.match(unit, /^ExecStart=\/usr\/bin\/node \/home\/sam\/exomem\/dx ts-node src\/scripts\/link\.ts start$/mu);
  assert.doesNotMatch(unit, /EXOMEM_ENV_FILE/u);
});

void test('link state is written privately and read back', () => {
  const directory = mkdtempSync(join(tmpdir(), 'exomem-link-state-'));
  const path = join(directory, 'nested/link.json');
  const state = {
    version: 1 as const,
    deviceId: 'device-1',
    deviceToken: 'd'.repeat(40),
    deviceName: 'test-device',
    accountLabel: 'sam@example.com',
    relayUrl: 'wss://mcp.exomem.io/link',
    pairedAt: '2026-11-01T12:00:00.000Z',
    demo: false,
  };

  try {
    writeLinkState(path, state);
    assert.deepEqual(readLinkState(path), state);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(readLinkState(join(directory, 'missing.json')), undefined);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test('link config defaults to the exomem.io origins and refuses plain transport off loopback', () => {
  const config = readLinkConfig({ EXOMEM_MCP_TOKEN: TOKEN, EXOMEM_LINK_DEVICE_NAME: 'Sam’s MacBook.local' });

  assert.equal(config.pairingBaseUrl, 'https://exomem.io');
  assert.equal(config.statePath, join(REPOSITORY_ROOT, 'local/link.json'));
  assert.equal(config.statusPath, join(REPOSITORY_ROOT, 'local/link.status.json'));
  assert.equal(config.deviceName, 'Sams MacBook');
  assert.equal(config.maxConcurrentRequests, 4);
  assert.equal(config.localServer.mcpUrl, 'http://127.0.0.1:7411/mcp');

  assert.throws(
    () => readLinkConfig({ EXOMEM_MCP_TOKEN: TOKEN, EXOMEM_LINK_PAIRING_URL: 'http://exomem.io' }),
    /must use https:/u,
  );
});

void test('the link refuses a state file paired in the other workspace mode', async () => {
  const demoConfig = readLinkConfig({ EXOMEM_MCP_TOKEN: TOKEN, EXOMEM_MCP_DEMO_MODE: 'true', DATABASE_URL: 'postgresql://localhost/exomem_demo' });

  await assert.rejects(
    runLink({ config: demoConfig, state: PAIRED_STATE, log: () => undefined }),
    /paired as a non-demo device, but this env is demo/u,
  );
});

void test('the link refuses to start while another daemon holds the status file', () => {
  const directory = mkdtempSync(join(tmpdir(), 'exomem-link-status-'));
  const statusPath = join(directory, 'link.status.json');
  const status: LinkStatus = {
    pid: process.ppid,
    startedAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    connected: true,
    forwardedRequestCount: 0,
    failedRequestCount: 0,
    localServer: 'external',
  };

  const guard = (): void => {
    refuseWhenAnotherDaemonRuns(statusPath);
  };

  try {
    assert.doesNotThrow(guard, 'no status file');

    writeLinkStatus(statusPath, status);
    assert.throws(guard, /Another link daemon is already running .*pid/u);

    writeLinkStatus(statusPath, { ...status, pid: process.pid });
    assert.doesNotThrow(guard, 'our own pid');

    writeLinkStatus(statusPath, { ...status, pid: spawnSync('true').pid });
    assert.doesNotThrow(guard, 'a finished daemon');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

void test('the link refuses a stored relay URL with plain transport off loopback', async () => {
  const config = readLinkConfig({ EXOMEM_MCP_TOKEN: TOKEN });

  await assert.rejects(
    runLink({ config, state: { ...PAIRED_STATE, relayUrl: 'ws://relay.example/link' }, log: () => undefined }),
    /relayUrl in the link state must use wss:/u,
  );
});

void test('the exposure summary warns when the policy is not applied on the relay channel', () => {
  assert.match(
    describeLocalOnlyScope(readLinkConfig({ EXOMEM_MCP_TOKEN: TOKEN, EXOMEM_MCP_POLICY_CHANNELS: 'none' })),
    /^Warning: EXOMEM_MCP_POLICY_CHANNELS \(none\) does not include relay/u,
  );
  assert.doesNotMatch(describeLocalOnlyScope(readLinkConfig({ EXOMEM_MCP_TOKEN: TOKEN })), /^Warning/u);
});
