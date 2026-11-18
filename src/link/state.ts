import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { z } from 'zod';

import { LINK_REFUSAL_CODES } from './protocol';

const linkStateSchema = z.strictObject({
  version: z.literal(1),
  deviceId: z.string().min(1),
  deviceToken: z.string().min(32),
  deviceName: z.string().min(1),
  accountLabel: z.string(),
  relayUrl: z.string().url(),
  pairedAt: z.string().datetime(),
  demo: z.boolean(),
});

const linkStatusSchema = z.strictObject({
  pid: z.number().int(),
  startedAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  connected: z.boolean(),
  connectedSince: z.string().datetime().optional(),
  lastDisconnectedAt: z.string().datetime().optional(),
  lastError: z.string().optional(),
  refusal: z.strictObject({ code: z.enum(LINK_REFUSAL_CODES), message: z.string() }).optional(),
  forwardedRequestCount: z.number().int().nonnegative(),
  failedRequestCount: z.number().int().nonnegative(),
  localServer: z.enum(['external', 'in_process']),
});

export type LinkState = z.infer<typeof linkStateSchema>;
export type LinkStatus = z.infer<typeof linkStatusSchema>;

const readJsonFile = <T>(path: string, schema: z.ZodType<T>, label: string): T | undefined => {
  if (!existsSync(path)) {
    return undefined;
  }

  const parsed = schema.safeParse(JSON.parse(readFileSync(path, 'utf8')));

  if (!parsed.success) {
    throw new Error(`${label} at ${path} is malformed: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`);
  }

  return parsed.data;
};

// Written atomically with mode 0600: the file holds the device token.
const writePrivateJsonFile = (path: string, value: unknown): void => {
  const temporaryPath = `${path}.${String(process.pid)}.tmp`;

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  chmodSync(temporaryPath, 0o600);
  renameSync(temporaryPath, path);
};

export const readLinkState = (path: string): LinkState | undefined =>
  readJsonFile(path, linkStateSchema, 'Link state');

export const writeLinkState = (path: string, state: LinkState): void => {
  writePrivateJsonFile(path, linkStateSchema.parse(state));
};

export const readLinkStatus = (path: string): LinkStatus | undefined =>
  readJsonFile(path, linkStatusSchema, 'Link status');

export const writeLinkStatus = (path: string, status: LinkStatus): void => {
  writePrivateJsonFile(path, linkStatusSchema.parse(status));
};

export const removeLinkFiles = (paths: readonly string[]): void => {
  paths.forEach((path) => {
    rmSync(path, { force: true });
  });
};
