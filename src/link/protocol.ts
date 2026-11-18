// Exomem link protocol v1: the frames exchanged between a device's link daemon
// and the exomem.io relay over one WebSocket, plus the device pairing API.
//
// This file is copied verbatim into exomem-cloud (src/link/protocol.ts); both
// repositories pin its SHA-256 in a test. Change it in exomem first, bump
// LINK_PROTOCOL_VERSION for incompatible changes, then copy it across.
import { z } from 'zod';

export const LINK_PROTOCOL_VERSION = 1;

export const LINK_LIMITS = {
  maxRequestBodyBytes: 256 * 1024,
  maxResponseBodyBytes: 4 * 1024 * 1024,
  maxFrameBytes: 5 * 1024 * 1024,
  requestTimeoutMs: 60_000,
  pingIntervalMs: 20_000,
  idleTimeoutMs: 60_000,
  helloTimeoutMs: 10_000,
} as const;

export const LINK_DEVICE_TOKEN_HEADER = 'authorization';
export const LINK_PROTOCOL_HEADER = 'x-exomem-link-protocol';

// Headers the relay forwards to the device and the device returns, lower-case.
// Everything else (cookies, authorization, forwarding headers) stays on the relay.
const FORWARDED_REQUEST_HEADER_PATTERN = /^(accept|content-type|mcp-[a-z0-9-]+)$/u;
const FORWARDED_RESPONSE_HEADER_PATTERN = /^(content-type|mcp-[a-z0-9-]+)$/u;

export const isForwardedRequestHeader = (name: string): boolean =>
  FORWARDED_REQUEST_HEADER_PATTERN.test(name.toLowerCase());

export const isForwardedResponseHeader = (name: string): boolean =>
  FORWARDED_RESPONSE_HEADER_PATTERN.test(name.toLowerCase());

export const pickForwardedHeaders = (
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
  isForwarded: (name: string) => boolean,
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(headers)
      .filter((entry): entry is [string, string | readonly string[]] => entry[1] !== undefined)
      .filter(([name]) => isForwarded(name))
      .map(([name, value]) => [name.toLowerCase(), typeof value === 'string' ? value : value.join(', ')]),
  );

const headersSchema = z.record(z.string(), z.string());
const requestIdSchema = z.string().min(1).max(64);

export const LINK_FAILURE_CODES = [
  'local_server_unreachable',
  'local_timeout',
  'response_too_large',
  'request_too_large',
  'device_busy',
] as const;

export const LINK_REFUSAL_CODES = ['update_required', 'unauthorized', 'replaced', 'revoked'] as const;

export type LinkFailureCode = (typeof LINK_FAILURE_CODES)[number];
export type LinkRefusalCode = (typeof LINK_REFUSAL_CODES)[number];

// Device → relay, first frame after the socket opens.
export const helloFrameSchema = z.strictObject({
  type: z.literal('hello'),
  protocolVersion: z.number().int().positive(),
  toolContractVersion: z.number().int().positive(),
  serverVersion: z.string().min(1).max(64),
  deviceName: z.string().min(1).max(64),
  demo: z.boolean(),
  maxConcurrentRequests: z.number().int().positive().max(64),
});

// Relay → device, accepts the hello.
export const welcomeFrameSchema = z.strictObject({
  type: z.literal('welcome'),
  protocolVersion: z.number().int().positive(),
  deviceId: z.string().min(1).max(64),
  accountLabel: z.string().max(254).optional(),
});

// Relay → device, then the relay closes the socket. `update_required` and
// `unauthorized` mean the daemon must not reconnect until the user acts.
export const refuseFrameSchema = z.strictObject({
  type: z.literal('refuse'),
  code: z.enum(LINK_REFUSAL_CODES),
  message: z.string().max(500),
});

// Relay → device: one MCP HTTP POST, body verbatim.
export const requestFrameSchema = z.strictObject({
  type: z.literal('request'),
  id: requestIdSchema,
  headers: headersSchema,
  body: z.string(),
});

// Device → relay: the local server's answer, status/content type/body verbatim
// (2025-era MCP clients get text/event-stream even in JSON mode).
export const responseFrameSchema = z.strictObject({
  type: z.literal('response'),
  id: requestIdSchema,
  status: z.number().int().min(100).max(599),
  headers: headersSchema,
  body: z.string(),
});

// Device → relay: the request could not be answered by the local server.
export const failureFrameSchema = z.strictObject({
  type: z.literal('failure'),
  id: requestIdSchema,
  code: z.enum(LINK_FAILURE_CODES),
  message: z.string().max(500),
});

export const pingFrameSchema = z.strictObject({
  type: z.literal('ping'),
  sentAt: z.number().int().nonnegative(),
});

export const pongFrameSchema = z.strictObject({
  type: z.literal('pong'),
  sentAt: z.number().int().nonnegative(),
});

export const relayToDeviceFrameSchema = z.discriminatedUnion('type', [
  welcomeFrameSchema,
  refuseFrameSchema,
  requestFrameSchema,
  pingFrameSchema,
  pongFrameSchema,
]);

export const deviceToRelayFrameSchema = z.discriminatedUnion('type', [
  helloFrameSchema,
  responseFrameSchema,
  failureFrameSchema,
  pingFrameSchema,
  pongFrameSchema,
]);

export type HelloFrame = z.infer<typeof helloFrameSchema>;
export type WelcomeFrame = z.infer<typeof welcomeFrameSchema>;
export type RefuseFrame = z.infer<typeof refuseFrameSchema>;
export type RequestFrame = z.infer<typeof requestFrameSchema>;
export type ResponseFrame = z.infer<typeof responseFrameSchema>;
export type FailureFrame = z.infer<typeof failureFrameSchema>;
export type PingFrame = z.infer<typeof pingFrameSchema>;
export type PongFrame = z.infer<typeof pongFrameSchema>;
export type RelayToDeviceFrame = z.infer<typeof relayToDeviceFrameSchema>;
export type DeviceToRelayFrame = z.infer<typeof deviceToRelayFrameSchema>;

export const encodeFrame = (frame: RelayToDeviceFrame | DeviceToRelayFrame): string => JSON.stringify(frame);

const decodeWith = <T>(schema: z.ZodType<T>, raw: string, direction: string): T => {
  if (Buffer.byteLength(raw, 'utf8') > LINK_LIMITS.maxFrameBytes) {
    throw new Error(`${direction} frame exceeds ${LINK_LIMITS.maxFrameBytes} bytes.`);
  }

  const parsed = schema.safeParse(JSON.parse(raw));

  if (!parsed.success) {
    throw new Error(`Invalid ${direction} frame: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`);
  }

  return parsed.data;
};

export const decodeRelayToDeviceFrame = (raw: string): RelayToDeviceFrame =>
  decodeWith(relayToDeviceFrameSchema, raw, 'relay-to-device');

export const decodeDeviceToRelayFrame = (raw: string): DeviceToRelayFrame =>
  decodeWith(deviceToRelayFrameSchema, raw, 'device-to-relay');

// Device pairing (device-code style, RFC 8628 shape) on the exomem.io origin.
export const LINK_PAIRING_PATHS = {
  start: '/link/pair/start',
  poll: '/link/pair/poll',
  revoke: '/link/device/revoke',
} as const;

export const pairStartRequestSchema = z.strictObject({
  deviceName: z.string().min(1).max(64),
  protocolVersion: z.number().int().positive(),
  demo: z.boolean(),
});

export const pairStartResponseSchema = z.strictObject({
  deviceCode: z.string().min(16).max(256),
  userCode: z.string().min(4).max(16),
  verificationUri: z.string().url(),
  verificationUriComplete: z.string().url(),
  expiresInSeconds: z.number().int().positive(),
  intervalSeconds: z.number().int().positive(),
});

export const pairPollRequestSchema = z.strictObject({
  deviceCode: z.string().min(16).max(256),
});

export const pairPollResponseSchema = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('pending') }),
  z.strictObject({ status: z.literal('slow_down') }),
  z.strictObject({ status: z.literal('expired') }),
  z.strictObject({ status: z.literal('denied') }),
  z.strictObject({
    status: z.literal('approved'),
    deviceId: z.string().min(1).max(64),
    deviceToken: z.string().min(32).max(256),
    accountLabel: z.string().max(254),
    relayUrl: z.string().url(),
  }),
]);

export type PairStartRequest = z.infer<typeof pairStartRequestSchema>;
export type PairStartResponse = z.infer<typeof pairStartResponseSchema>;
export type PairPollRequest = z.infer<typeof pairPollRequestSchema>;
export type PairPollResponse = z.infer<typeof pairPollResponseSchema>;
