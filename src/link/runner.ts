import { z } from 'zod';

import { TOOL_CONTRACT_VERSION } from '../mcp/contract';
import { startMcpHttpServer } from '../mcp/http-server';
import { readPackageVersion } from '../mcp/server';
import {
  listLocalOnlyCollectionIds,
  listLocalOnlySourceKeys,
  loadRemoteExposurePolicy,
} from '../query/exposure-policy';

import { assertSecureUrl, LinkConfig } from './config';
import { LinkDaemonHandle, LinkStopReason, startLinkDaemon } from './daemon';
import { forwardToLocalServer } from './forwarder';
import { LinkState, LinkStatus, readLinkStatus, writeLinkStatus } from './state';

const healthSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('exomem'),
  serverVersion: z.string(),
  toolContractVersion: z.number().int().positive(),
  demo: z.boolean(),
});

export interface LocalServerHandle {
  readonly mode: LinkStatus['localServer'];
  readonly serverVersion: string;
  readonly toolContractVersion: number;
  readonly close: () => Promise<void>;
}

const HEALTH_PROBE_TIMEOUT_MS = 2_000;

const describeMode = (demo: boolean): string => (demo ? 'demo' : 'non-demo');

const probeLocalServer = async (healthUrl: string): Promise<z.infer<typeof healthSchema> | undefined> => {
  try {
    const response = await fetch(healthUrl, { signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS) });

    return response.ok ? healthSchema.parse(await response.json()) : undefined;
  } catch {
    return undefined;
  }
};

// Reuses a running `pnpm mcp:http` on the configured port, otherwise serves the
// HTTP MCP endpoint from this process, so one service covers both.
export const ensureLocalServer = async (config: LinkConfig): Promise<LocalServerHandle> => {
  const running = await probeLocalServer(config.localServer.healthUrl);

  if (running !== undefined) {
    if (running.demo !== config.demo) {
      throw new Error(
        `${config.localServer.healthUrl} serves a ${describeMode(running.demo)} instance, but this env is ${describeMode(config.demo)}. Check EXOMEM_MCP_HTTP_PORT and EXOMEM_ENV_FILE.`,
      );
    }

    return {
      mode: 'external',
      serverVersion: running.serverVersion,
      toolContractVersion: running.toolContractVersion,
      close: () => Promise.resolve(),
    };
  }

  const started = await startMcpHttpServer();

  return {
    mode: 'in_process',
    serverVersion: readPackageVersion(),
    toolContractVersion: TOOL_CONTRACT_VERSION,
    close: started.close,
  };
};

export const describeLocalOnlyScope = (config: LinkConfig): string => {
  if (!config.mcpHttp.policyChannels.includes('relay')) {
    return `Warning: EXOMEM_MCP_POLICY_CHANNELS (${config.mcpHttp.policyChannels.join(',') || 'none'}) does not include relay, so the remote exposure policy is not applied and every source and collection is reachable through exomem.io.`;
  }

  const policy = loadRemoteExposurePolicy(config.mcpHttp.exposurePolicyPath);
  const sources = listLocalOnlySourceKeys(policy);
  const collections = listLocalOnlyCollectionIds(policy);

  if (sources.length === 0 && collections.length === 0) {
    return 'Reachable through exomem.io: every ingested source and collection.';
  }

  return `Local-only (hidden from exomem.io): ${[
    ...sources.map((key) => `source ${key}`),
    ...collections.map((id) => `collection ${id}`),
  ].join(', ')}`;
};

export interface RunningLink {
  readonly daemon: LinkDaemonHandle;
  readonly localServer: LocalServerHandle;
  readonly finished: Promise<LinkStopReason>;
}

const isProcessAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
};

// The relay lets the newest connection win, so two daemons on one link state
// would evict each other every second; the second one refuses to start.
export const refuseWhenAnotherDaemonRuns = (statusPath: string): void => {
  const status = readLinkStatus(statusPath);

  if (status !== undefined && status.pid !== process.pid && isProcessAlive(status.pid)) {
    throw new Error(
      `Another link daemon is already running for this link state (pid ${String(status.pid)}, started ${status.startedAt}). Stop it first: Ctrl-C the terminal running \`pnpm link:start\`, or \`pnpm link:install-service --uninstall\` for the service. If no link is running, delete ${statusPath}.`,
    );
  }
};

export const runLink = async (input: {
  readonly config: LinkConfig;
  readonly state: LinkState;
  readonly log: (line: string) => void;
}): Promise<RunningLink> => {
  const { config, state, log } = input;

  // A token paired under the demo account must never front a personal
  // workspace (or the reverse), whichever env named the state file.
  if (state.demo !== config.demo) {
    throw new Error(
      `${config.statePath} was paired as a ${describeMode(state.demo)} device, but this env is ${describeMode(config.demo)}. Check EXOMEM_LINK_STATE_PATH and EXOMEM_ENV_FILE.`,
    );
  }

  const relayUrl = assertSecureUrl(state.relayUrl, 'wss:', 'ws:', 'relayUrl in the link state');

  refuseWhenAnotherDaemonRuns(config.statusPath);

  const localServer = await ensureLocalServer(config);
  const startedAt = new Date().toISOString();
  // mutating: status counters the daemon events update and the status file mirrors.
  const mutatingStatus: { current: LinkStatus } = {
    current: {
      pid: process.pid,
      startedAt,
      updatedAt: startedAt,
      connected: false,
      forwardedRequestCount: 0,
      failedRequestCount: 0,
      localServer: localServer.mode,
    },
  };
  const updateStatus = (patch: Partial<LinkStatus>): void => {
    mutatingStatus.current = { ...mutatingStatus.current, ...patch, updatedAt: new Date().toISOString() };
    writeLinkStatus(config.statusPath, mutatingStatus.current);
  };

  updateStatus({});
  log(`local server ${localServer.mode === 'external' ? 'already running' : 'started in this process'} at ${config.localServer.mcpUrl}`);
  log(describeLocalOnlyScope(config));

  const daemon = startLinkDaemon({
    relayUrl,
    deviceToken: state.deviceToken,
    hello: {
      toolContractVersion: localServer.toolContractVersion,
      serverVersion: localServer.serverVersion,
      deviceName: state.deviceName,
      demo: config.demo,
    },
    forward: (frame) =>
      forwardToLocalServer(frame, { target: config.localServer, timeoutMs: config.requestTimeoutMs }),
    maxConcurrentRequests: config.maxConcurrentRequests,
    log,
    events: {
      onConnected: () => {
        updateStatus({ connected: true, connectedSince: new Date().toISOString(), lastError: undefined });
      },
      onDisconnected: (reason) => {
        updateStatus({ connected: false, lastDisconnectedAt: new Date().toISOString(), lastError: reason });
      },
      onRequestCompleted: (summary) => {
        updateStatus({
          forwardedRequestCount: mutatingStatus.current.forwardedRequestCount + 1,
          failedRequestCount:
            mutatingStatus.current.failedRequestCount + (summary.failureCode === undefined ? 0 : 1),
        });
      },
    },
  });
  const finished = daemon.done.then(async (reason) => {
    updateStatus({
      connected: false,
      ...(reason.kind === 'refused' ? { refusal: { code: reason.code, message: reason.message } } : {}),
    });
    await localServer.close();

    return reason;
  });

  return { daemon, localServer, finished };
};

export const describeRefusal = (reason: Extract<LinkStopReason, { readonly kind: 'refused' }>): string => {
  switch (reason.code) {
    case 'update_required':
      return 'exomem.io needs a newer Exomem on this device. Run `git pull && pnpm install`, then restart the link.';
    case 'unauthorized':
    case 'revoked':
      return 'exomem.io no longer accepts this device. Run `pnpm link:unlink` and `pnpm link:pair` to pair again.';
    case 'replaced':
      return 'Another device was paired to this account and replaced this one. Run `pnpm link:pair` here to switch back.';
  }
};
