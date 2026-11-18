import { join } from 'node:path';

import { REPOSITORY_ROOT } from '../config/repository-paths';
import { parseCliArgs, readBooleanArg } from '../ingestion/core/cli';
import { assertSecureUrl, readLinkConfig, LinkConfig } from '../link/config';
import { revokeDevice, startPairing, waitForPairingApproval } from '../link/pairing';
import { describeLocalOnlyScope, describeRefusal, runLink } from '../link/runner';
import {
  buildServiceFile,
  describeLoadCommands,
  loadService,
  readServiceState,
  resolveServicePlatform,
  resolveServiceTarget,
  ServiceTarget,
  uninstallService,
  writeServiceFile,
} from '../link/service';
import { LinkState, readLinkState, readLinkStatus, removeLinkFiles, writeLinkState } from '../link/state';

const USAGE = `Usage:
  pnpm link:pair [--force]                 Pair this machine with your exomem.io account (opens an approval code)
  pnpm link:start                          Run the link daemon in the foreground (also serves the local HTTP MCP endpoint)
  pnpm link:status [--json]                Pairing, service and connection state
  pnpm link:unlink                         Revoke this device on exomem.io and forget the device token
  pnpm link:install-service [--load] [--print] [--uninstall]
                                           Write the launchd agent / systemd user unit that keeps the daemon running
`;

const log = (line: string): void => {
  process.stderr.write(`[exomem-link] ${line}\n`);
};

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolveSleep) => {
    setTimeout(resolveSleep, milliseconds);
  });

const requireLinkState = (config: LinkConfig): LinkState => {
  const state = readLinkState(config.statePath);

  if (state === undefined) {
    throw new Error('This machine is not paired with exomem.io yet. Run `pnpm link:pair` first.');
  }

  return state;
};

const pair = async (config: LinkConfig, args: Map<string, string | boolean>): Promise<void> => {
  const existing = readLinkState(config.statePath);

  if (existing !== undefined && !readBooleanArg(args, 'force')) {
    print(`Already paired as "${existing.deviceName}" (${existing.deviceId}) for ${existing.accountLabel}. Pass --force to pair again.`);
    return;
  }

  const pairingOptions = { pairingBaseUrl: config.pairingBaseUrl };

  // The old token must be dead before it is forgotten: a daemon still running
  // on it would otherwise stay authorised with no way left to revoke it. Once
  // it is dead the state goes too, so a pairing that then fails or is denied
  // leaves this machine unpaired rather than holding a revoked token.
  if (existing !== undefined) {
    await revokeDevice(pairingOptions, existing.deviceToken).catch((error: unknown) => {
      throw new Error(
        `Could not revoke the previous pairing ${existing.deviceId} on exomem.io (${describeError(error)}). Nothing was changed; retry when exomem.io is reachable, or remove the device on https://exomem.io/link and run \`pnpm link:unlink\` first.`,
      );
    });
    removeLinkFiles([config.statePath, config.statusPath]);
    print(`Revoked the previous pairing ${existing.deviceId} on exomem.io.`);
  }

  const started = await startPairing(pairingOptions, { deviceName: config.deviceName, demo: config.demo });

  print(`Open ${started.verificationUriComplete}`);
  print(`and confirm the code ${started.userCode} (valid for ${String(Math.round(started.expiresInSeconds / 60))} minutes).`);
  print('Waiting for approval...');

  const outcome = await waitForPairingApproval(pairingOptions, started, { sleep, now: Date.now });

  if (outcome.kind !== 'approved') {
    throw new Error(outcome.kind === 'expired' ? 'The pairing code expired. Run `pnpm link:pair` again.' : 'Pairing was denied on exomem.io.');
  }

  writeLinkState(config.statePath, {
    version: 1,
    deviceId: outcome.approval.deviceId,
    deviceToken: outcome.approval.deviceToken,
    deviceName: config.deviceName,
    accountLabel: outcome.approval.accountLabel,
    relayUrl: assertSecureUrl(outcome.approval.relayUrl, 'wss:', 'ws:', 'The relay URL from exomem.io'),
    pairedAt: new Date().toISOString(),
    demo: config.demo,
  });
  print(`Paired "${config.deviceName}" with ${outcome.approval.accountLabel}.`);
  print(describeLocalOnlyScope(config));
  print(
    existing === undefined
      ? 'Next: `pnpm link:install-service --load` keeps the link running, or `pnpm link:start` runs it in this terminal.'
      : 'A running link daemon still holds the old token: reload it with `pnpm link:install-service --load`, or restart `pnpm link:start`.',
  );
};

const start = async (config: LinkConfig): Promise<void> => {
  const state = requireLinkState(config);
  const running = await runLink({ config, state, log });
  const shutdown = (): void => {
    void running.daemon.stop();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  const reason = await running.finished;

  if (reason.kind === 'refused') {
    log(`${describeRefusal(reason)} exomem.io said: ${reason.message}`);
  }

  process.exit(0);
};

const resolveServiceTargetForConfig = (): ServiceTarget =>
  resolveServiceTarget({ platform: resolveServicePlatform(), envFile: process.env.EXOMEM_ENV_FILE });

const status = async (config: LinkConfig, args: Map<string, string | boolean>): Promise<void> => {
  const state = readLinkState(config.statePath);
  const daemonStatus = readLinkStatus(config.statusPath);
  const target = resolveServiceTargetForConfig();
  const service = readServiceState(target);
  const localHealthy = await fetch(config.localServer.healthUrl, { signal: AbortSignal.timeout(2_000) })
    .then((response) => response.ok)
    .catch(() => false);
  const summary = {
    paired: state !== undefined,
    device: state === undefined ? undefined : { id: state.deviceId, name: state.deviceName, account: state.accountLabel, relayUrl: state.relayUrl, pairedAt: state.pairedAt },
    demo: config.demo,
    service: { name: target.name, file: target.filePath, ...service },
    localServer: { url: config.localServer.mcpUrl, healthy: localHealthy },
    daemon: daemonStatus,
    exposure: describeLocalOnlyScope(config),
  };

  if (readBooleanArg(args, 'json')) {
    print(JSON.stringify(summary, null, 2));
    return;
  }

  print(state === undefined ? 'Paired: no (run `pnpm link:pair`)' : `Paired: "${state.deviceName}" (${state.deviceId}) for ${state.accountLabel} via ${state.relayUrl}`);
  print(`Service ${target.name}: ${service.installed ? 'installed' : 'not installed'}, ${service.loaded ? 'loaded' : 'not loaded'}`);
  print(`Local MCP server ${config.localServer.mcpUrl}: ${localHealthy ? 'healthy' : 'not answering'}`);
  print(
    daemonStatus === undefined
      ? 'Daemon: never started'
      : `Daemon: ${daemonStatus.connected ? `connected since ${daemonStatus.connectedSince ?? '?'}` : 'not connected'}; last update ${daemonStatus.updatedAt}; forwarded ${String(daemonStatus.forwardedRequestCount)} (${String(daemonStatus.failedRequestCount)} failed)${daemonStatus.refusal === undefined ? '' : `; refused: ${daemonStatus.refusal.code}`}${daemonStatus.lastError === undefined ? '' : `; last error: ${daemonStatus.lastError}`}`,
  );
  print(`Exposure: ${summary.exposure}`);
};

const unlink = async (config: LinkConfig): Promise<void> => {
  const state = readLinkState(config.statePath);

  if (state === undefined) {
    print('This machine is not paired; nothing to unlink.');
    return;
  }

  // The token is forgotten only once exomem.io has revoked it (or no longer
  // knows it); otherwise a running daemon would keep its access with no way
  // left to retry the revocation locally.
  await revokeDevice({ pairingBaseUrl: config.pairingBaseUrl }, state.deviceToken).catch((error: unknown) => {
    throw new Error(
      `Could not reach exomem.io to revoke ${state.deviceId} (${describeError(error)}). The pairing was kept; retry when exomem.io is reachable, or remove the device on https://exomem.io/link and run unlink again.`,
    );
  });
  print(`Revoked ${state.deviceId} on exomem.io.`);
  removeLinkFiles([config.statePath, config.statusPath]);
  print(`Removed ${config.statePath}.`);

  const target = resolveServiceTargetForConfig();

  if (readServiceState(target).installed) {
    print('The background service is still installed; `pnpm link:install-service --uninstall` removes it.');
  }
};

const installService = (args: Map<string, string | boolean>): void => {
  const target = resolveServiceTargetForConfig();

  if (readBooleanArg(args, 'uninstall')) {
    uninstallService(target);
    print(`Removed ${target.name} (${target.filePath}).`);
    return;
  }

  const logPath = join(REPOSITORY_ROOT, 'local/logs', `${target.name}.log`);
  const content = buildServiceFile(target, {
    repositoryRoot: REPOSITORY_ROOT,
    nodePath: process.execPath,
    envFile: process.env.EXOMEM_ENV_FILE,
    logPath,
  });

  if (readBooleanArg(args, 'print')) {
    print(content);
    return;
  }

  writeServiceFile(target, content, logPath);
  print(`Wrote ${target.filePath} (logs: ${logPath}).`);

  if (readBooleanArg(args, 'load')) {
    loadService(target);
    print(`Loaded ${target.name}.`);
    return;
  }

  print(`Load it with: ${describeLoadCommands(target).join(' && ')}  (or re-run with --load)`);
  print('The machine must stay awake and online for exomem.io to reach it.');
};

const main = async (): Promise<void> => {
  const argv = process.argv.slice(2);
  const command = argv.length > 0 ? argv[0] : undefined;
  const args = parseCliArgs(argv.slice(1));

  if (command === undefined || args.has('help')) {
    print(USAGE);
    return;
  }

  switch (command) {
    case 'pair':
      return pair(readLinkConfig(), args);
    case 'start':
      return start(readLinkConfig());
    case 'status':
      return status(readLinkConfig(), args);
    case 'unlink':
      return unlink(readLinkConfig());
    case 'install-service':
      installService(args);
      return;
    default:
      throw new Error(`Unknown link command "${command}".\n${USAGE}`);
  }
};

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
