import { PassageRef } from './types';

export interface PassageAnchor {
  readonly textChunkId?: string;
  readonly chunkIndex?: number;
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: string;
  readonly endMs?: string;
  readonly windowKey?: string;
  readonly anchorRank?: number;
}

export interface PassageRefPayload {
  readonly recordId: string;
  readonly recordVersionId: string;
  readonly anchor: PassageAnchor;
}

interface EncodedPayloadV1 {
  readonly v: 1;
  readonly r: string;
  readonly rv: string;
  readonly a?: {
    readonly tc?: string;
    readonly ci?: number;
    readonly cs?: number;
    readonly ce?: number;
    readonly sm?: string;
    readonly em?: string;
    readonly wk?: string;
    readonly ar?: number;
  };
}

const PASSAGE_REF_PREFIX = 'passage_ref_v1_';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export const encodePassageRef = (payload: PassageRefPayload): PassageRef => {
  validateUuid(payload.recordId, 'recordId');
  validateUuid(payload.recordVersionId, 'recordVersionId');

  const encodedPayload: EncodedPayloadV1 = {
    v: 1,
    r: payload.recordId,
    rv: payload.recordVersionId,
    a: {
      ...(payload.anchor.textChunkId === undefined
        ? {}
        : {
            tc: payload.anchor.textChunkId,
          }),
      ...(payload.anchor.chunkIndex === undefined
        ? {}
        : {
            ci: payload.anchor.chunkIndex,
          }),
      ...(payload.anchor.charStart === undefined
        ? {}
        : {
            cs: payload.anchor.charStart,
          }),
      ...(payload.anchor.charEnd === undefined
        ? {}
        : {
            ce: payload.anchor.charEnd,
          }),
      ...(payload.anchor.startMs === undefined
        ? {}
        : {
            sm: payload.anchor.startMs,
          }),
      ...(payload.anchor.endMs === undefined
        ? {}
        : {
            em: payload.anchor.endMs,
          }),
      ...(payload.anchor.windowKey === undefined
        ? {}
        : {
            wk: payload.anchor.windowKey,
          }),
      ...(payload.anchor.anchorRank === undefined
        ? {}
        : {
            ar: payload.anchor.anchorRank,
          }),
    },
  };

  const serialized = JSON.stringify(encodedPayload);
  const token = Buffer.from(serialized, 'utf8').toString('base64url');

  return `${PASSAGE_REF_PREFIX}${token}`;
};

export const decodePassageRef = (passageRef: PassageRef): PassageRefPayload => {
  if (!passageRef.startsWith(PASSAGE_REF_PREFIX)) {
    throw new Error('Invalid passageRef: missing expected prefix.');
  }

  const encoded = passageRef.slice(PASSAGE_REF_PREFIX.length);

  if (encoded.length === 0) {
    throw new Error('Invalid passageRef: empty payload.');
  }

  const decodedJson = Buffer.from(encoded, 'base64url').toString('utf8');
  const payload = JSON.parse(decodedJson) as unknown;

  if (typeof payload !== 'object' || payload === null) {
    throw new Error('Invalid passageRef: payload must be an object.');
  }

  const typed = payload as Partial<EncodedPayloadV1>;

  if (typed.v !== 1) {
    throw new Error(
      `Invalid passageRef: unsupported version "${String(typed.v)}".`,
    );
  }

  validateUuid(typed.r, 'recordId');
  validateUuid(typed.rv, 'recordVersionId');

  const anchor = (typed as { a?: unknown }).a;

  if (typeof anchor !== 'object' || anchor === null) {
    throw new Error('Invalid passageRef: anchor is missing.');
  }

  const typedAnchor = anchor as Partial<NonNullable<EncodedPayloadV1['a']>>;
  const chunkIndex = normalizeOptionalInteger(
    typedAnchor.ci,
    'anchor.chunkIndex',
  );
  const charStart = normalizeOptionalInteger(
    typedAnchor.cs,
    'anchor.charStart',
  );
  const charEnd = normalizeOptionalInteger(typedAnchor.ce, 'anchor.charEnd');
  const anchorRank = normalizeOptionalInteger(
    typedAnchor.ar,
    'anchor.anchorRank',
  );
  const textChunkId = normalizeOptionalUuid(
    typedAnchor.tc,
    'anchor.textChunkId',
  );
  const startMs = normalizeOptionalString(typedAnchor.sm, 'anchor.startMs');
  const endMs = normalizeOptionalString(typedAnchor.em, 'anchor.endMs');
  const windowKey = normalizeOptionalString(
    typedAnchor.wk,
    'anchor.windowKey',
  );

  if (
    textChunkId === undefined &&
    chunkIndex === undefined &&
    charStart === undefined &&
    startMs === undefined
  ) {
    throw new Error(
      'Invalid passageRef: anchor must include at least one location field.',
    );
  }

  if (
    charStart !== undefined &&
    charEnd !== undefined &&
    charEnd < charStart
  ) {
    throw new Error(
      `Invalid passageRef: anchor.charEnd (${charEnd}) is before anchor.charStart (${charStart}).`,
    );
  }

  return {
    recordId: typed.r,
    recordVersionId: typed.rv,
    anchor: {
      textChunkId,
      chunkIndex,
      charStart,
      charEnd,
      startMs,
      endMs,
      windowKey,
      anchorRank,
    },
  };
};

function validateUuid(value: unknown, fieldName: string): asserts value is string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new Error(`Invalid passageRef: "${fieldName}" must be a UUID.`);
  }
}

function normalizeOptionalUuid(
  value: unknown,
  fieldName: string,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  validateUuid(value, fieldName);

  return value;
}

function normalizeOptionalInteger(
  value: unknown,
  fieldName: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(
      `Invalid passageRef: "${fieldName}" must be a non-negative integer.`,
    );
  }

  return value;
}

function normalizeOptionalString(
  value: unknown,
  fieldName: string,
): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== 'string') {
    throw new Error(`Invalid passageRef: "${fieldName}" must be a string.`);
  }

  const normalized = value.trim();

  if (normalized.length === 0) {
    throw new Error(`Invalid passageRef: "${fieldName}" must not be empty.`);
  }

  return normalized;
}
