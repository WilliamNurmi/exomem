import { z } from 'zod';

import {
  LINK_PAIRING_PATHS,
  LINK_PROTOCOL_VERSION,
  pairPollResponseSchema,
  PairPollResponse,
  pairStartResponseSchema,
  PairStartResponse,
} from './protocol';

export interface PairingClientOptions {
  readonly pairingBaseUrl: string;
  readonly fetchImplementation?: typeof fetch;
  readonly requestTimeoutMs?: number;
}

export type ApprovedPairing = Extract<PairPollResponse, { readonly status: 'approved' }>;

export type PairingOutcome =
  | { readonly kind: 'approved'; readonly approval: ApprovedPairing }
  | { readonly kind: 'expired' }
  | { readonly kind: 'denied' };

const DEFAULT_PAIRING_REQUEST_TIMEOUT_MS = 15_000;
const SLOW_DOWN_INCREMENT_SECONDS = 5;

const postJson = async <T>(
  options: PairingClientOptions,
  path: string,
  body: unknown,
  schema: z.ZodType<T>,
  bearerToken?: string,
): Promise<T> => {
  const fetchImplementation = options.fetchImplementation ?? fetch;
  const response = await fetchImplementation(`${options.pairingBaseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...(bearerToken === undefined ? {} : { authorization: `Bearer ${bearerToken}` }),
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(options.requestTimeoutMs ?? DEFAULT_PAIRING_REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`${path} answered HTTP ${String(response.status)}.`);
  }

  const parsed = schema.safeParse(await response.json());

  if (!parsed.success) {
    throw new Error(`${path} returned an unexpected body: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`);
  }

  return parsed.data;
};

export const startPairing = (
  options: PairingClientOptions,
  input: { readonly deviceName: string; readonly demo: boolean },
): Promise<PairStartResponse> =>
  postJson(
    options,
    LINK_PAIRING_PATHS.start,
    { deviceName: input.deviceName, protocolVersion: LINK_PROTOCOL_VERSION, demo: input.demo },
    pairStartResponseSchema,
  );

export const pollPairing = (options: PairingClientOptions, deviceCode: string): Promise<PairPollResponse> =>
  postJson(options, LINK_PAIRING_PATHS.poll, { deviceCode }, pairPollResponseSchema);

export const revokeDevice = (options: PairingClientOptions, deviceToken: string): Promise<unknown> =>
  postJson(options, LINK_PAIRING_PATHS.revoke, {}, z.unknown(), deviceToken);

// Polls until the user approves on exomem.io, the code expires, or the user
// denies; `slow_down` widens the interval as in RFC 8628.
export const waitForPairingApproval = async (
  options: PairingClientOptions,
  started: PairStartResponse,
  dependencies: {
    readonly sleep: (milliseconds: number) => Promise<void>;
    readonly now: () => number;
  },
): Promise<PairingOutcome> => {
  const deadline = dependencies.now() + started.expiresInSeconds * 1_000;

  const pollAfter = async (intervalSeconds: number): Promise<PairingOutcome> => {
    if (dependencies.now() >= deadline) {
      return { kind: 'expired' };
    }

    await dependencies.sleep(intervalSeconds * 1_000);
    const polled = await pollPairing(options, started.deviceCode);

    switch (polled.status) {
      case 'approved':
        return { kind: 'approved', approval: polled };
      case 'expired':
        return { kind: 'expired' };
      case 'denied':
        return { kind: 'denied' };
      case 'slow_down':
        return pollAfter(intervalSeconds + SLOW_DOWN_INCREMENT_SECONDS);
      case 'pending':
        return pollAfter(intervalSeconds);
    }
  };

  return pollAfter(started.intervalSeconds);
};
