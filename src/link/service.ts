import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export type ServicePlatform = 'launchd' | 'systemd';

export interface ServiceDefinitionInput {
  readonly repositoryRoot: string;
  readonly nodePath: string;
  readonly envFile?: string;
  readonly logPath: string;
}

export interface ServiceTarget {
  readonly platform: ServicePlatform;
  readonly name: string;
  readonly filePath: string;
}

export interface ServiceState {
  readonly installed: boolean;
  readonly loaded: boolean;
}

const BASE_LAUNCHD_LABEL = 'io.exomem.link';
const BASE_SYSTEMD_UNIT = 'exomem-link';

// One service per Exomem instance: `.env.demo` → `io.exomem.link.demo`.
export const resolveServiceSuffix = (envFile: string | undefined): string | undefined => {
  if (envFile === undefined || envFile.trim().length === 0) {
    return undefined;
  }

  const suffix = basename(envFile).replace(/^\.env\.?/u, '').replace(/[^a-z0-9-]+/giu, '-').toLowerCase();

  return suffix.length > 0 ? suffix : undefined;
};

export const resolveServicePlatform = (platform: NodeJS.Platform = process.platform): ServicePlatform => {
  if (platform === 'darwin') {
    return 'launchd';
  }

  if (platform === 'linux') {
    return 'systemd';
  }

  throw new Error(`link:install-service supports macOS (launchd) and Linux (systemd user units), not ${platform}.`);
};

export const resolveServiceTarget = (input: {
  readonly platform: ServicePlatform;
  readonly envFile?: string;
  readonly homeDirectory?: string;
}): ServiceTarget => {
  const suffix = resolveServiceSuffix(input.envFile);
  const home = input.homeDirectory ?? homedir();

  if (input.platform === 'launchd') {
    const name = suffix === undefined ? BASE_LAUNCHD_LABEL : `${BASE_LAUNCHD_LABEL}.${suffix}`;

    return { platform: 'launchd', name, filePath: join(home, 'Library/LaunchAgents', `${name}.plist`) };
  }

  const name = suffix === undefined ? BASE_SYSTEMD_UNIT : `${BASE_SYSTEMD_UNIT}-${suffix}`;

  return { platform: 'systemd', name, filePath: join(home, '.config/systemd/user', `${name}.service`) };
};

const escapeXml = (value: string): string =>
  value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');

const servicePath = (nodePath: string): string => `${dirname(nodePath)}:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`;

const programArguments = (input: ServiceDefinitionInput): readonly string[] => [
  input.nodePath,
  join(input.repositoryRoot, 'dx'),
  'ts-node',
  'src/scripts/link.ts',
  'start',
];

// KeepAlive only on failure: a refusal (revoked, replaced, update required)
// exits 0 and must not turn into a reconnect loop against the relay.
export const buildLaunchAgentPlist = (label: string, input: ServiceDefinitionInput): string => {
  const environment: Readonly<Record<string, string>> = {
    PATH: servicePath(input.nodePath),
    ...(input.envFile === undefined ? {} : { EXOMEM_ENV_FILE: input.envFile }),
  };
  const argumentLines = programArguments(input).map((argument) => `    <string>${escapeXml(argument)}</string>`);
  const environmentLines = Object.entries(environment).flatMap(([key, value]) => [
    `    <key>${escapeXml(key)}</key>`,
    `    <string>${escapeXml(value)}</string>`,
  ]);

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...argumentLines,
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${escapeXml(input.repositoryRoot)}</string>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    ...environmentLines,
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <dict>',
    '    <key>SuccessfulExit</key>',
    '    <false/>',
    '  </dict>',
    '  <key>ThrottleInterval</key>',
    '  <integer>10</integer>',
    '  <key>StandardOutPath</key>',
    `  <string>${escapeXml(input.logPath)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${escapeXml(input.logPath)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
};

const quoteSystemdArgument = (value: string): string =>
  /^[A-Za-z0-9_./@:+-]+$/u.test(value) ? value : `"${value.replace(/(["\\])/gu, '\\$1')}"`;

export const buildSystemdUnit = (input: ServiceDefinitionInput): string =>
  [
    '[Unit]',
    'Description=Exomem link daemon (exomem.io relay)',
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${quoteSystemdArgument(input.repositoryRoot)}`,
    `ExecStart=${programArguments(input).map(quoteSystemdArgument).join(' ')}`,
    `Environment=${quoteSystemdArgument(`PATH=${servicePath(input.nodePath)}`)}`,
    ...(input.envFile === undefined ? [] : [`Environment=${quoteSystemdArgument(`EXOMEM_ENV_FILE=${input.envFile}`)}`]),
    'Restart=on-failure',
    'RestartSec=10',
    `StandardOutput=append:${input.logPath}`,
    `StandardError=append:${input.logPath}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');

export const buildServiceFile = (target: ServiceTarget, input: ServiceDefinitionInput): string =>
  target.platform === 'launchd' ? buildLaunchAgentPlist(target.name, input) : buildSystemdUnit(input);

// Loading also replaces a daemon that is already running (an upgrade or a Node
// switch): launchd needs a bootout first, systemd a restart after enabling.
export const describeLoadCommands = (target: ServiceTarget): readonly string[] =>
  target.platform === 'launchd'
    ? [`launchctl bootout gui/$(id -u)/${target.name} 2>/dev/null; launchctl bootstrap gui/$(id -u) "${target.filePath}"`]
    : [
        'systemctl --user daemon-reload',
        `systemctl --user enable --now ${target.name}.service`,
        `systemctl --user restart ${target.name}.service`,
      ];

const runQuietly = (command: string, args: readonly string[]): number =>
  spawnSync(command, args, { stdio: 'ignore', shell: false }).status ?? 1;

const userDomain = (): string => `gui/${String(process.getuid?.() ?? 0)}`;

export const readServiceState = (target: ServiceTarget): ServiceState => ({
  installed: existsSync(target.filePath),
  loaded:
    target.platform === 'launchd'
      ? runQuietly('launchctl', ['print', `${userDomain()}/${target.name}`]) === 0
      : runQuietly('systemctl', ['--user', 'is-active', '--quiet', `${target.name}.service`]) === 0,
});

export const writeServiceFile = (target: ServiceTarget, content: string, logPath: string): void => {
  mkdirSync(dirname(target.filePath), { recursive: true });
  mkdirSync(dirname(logPath), { recursive: true });
  writeFileSync(target.filePath, content, 'utf8');
};

const loadLaunchAgent = (target: ServiceTarget): readonly number[] => {
  runQuietly('launchctl', ['bootout', `${userDomain()}/${target.name}`]);
  return [runQuietly('launchctl', ['bootstrap', userDomain(), target.filePath])];
};

const loadSystemdUnit = (target: ServiceTarget): readonly number[] => [
  runQuietly('systemctl', ['--user', 'daemon-reload']),
  runQuietly('systemctl', ['--user', 'enable', '--now', `${target.name}.service`]),
  runQuietly('systemctl', ['--user', 'restart', `${target.name}.service`]),
];

export const loadService = (target: ServiceTarget): void => {
  const results = target.platform === 'launchd' ? loadLaunchAgent(target) : loadSystemdUnit(target);

  if (results.some((status) => status !== 0)) {
    throw new Error(`Loading ${target.name} failed. Run manually: ${describeLoadCommands(target).join(' && ')}`);
  }
};

export const describeUnloadCommand = (target: ServiceTarget): string =>
  target.platform === 'launchd' ? `launchctl bootout gui/$(id -u)/${target.name}` : `systemctl --user disable --now ${target.name}.service`;

// Stopping a service that is not loaded also exits non-zero, so the outcome is
// read back instead: a daemon that is still running keeps its service file.
export const uninstallService = (target: ServiceTarget): void => {
  if (target.platform === 'launchd') {
    runQuietly('launchctl', ['bootout', `${userDomain()}/${target.name}`]);
  } else {
    runQuietly('systemctl', ['--user', 'disable', '--now', `${target.name}.service`]);
  }

  if (readServiceState(target).loaded) {
    throw new Error(`Stopping ${target.name} failed; the service file was kept. Run manually: ${describeUnloadCommand(target)}`);
  }

  rmSync(target.filePath, { force: true });

  if (target.platform === 'systemd') {
    runQuietly('systemctl', ['--user', 'daemon-reload']);
  }
};
