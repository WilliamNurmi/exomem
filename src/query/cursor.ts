interface OffsetCursorPayload {
  readonly offset: number;
}

const CURSOR_ENCODING = 'base64url';

export const decodeOffsetCursor = (cursor: string | undefined): number => {
  if (cursor === undefined) {
    return 0;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(cursor, CURSOR_ENCODING).toString('utf8'),
    ) as unknown;

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('offset' in parsed) ||
      typeof (parsed as { offset: unknown }).offset !== 'number'
    ) {
      throw new Error('Invalid cursor payload.');
    }

    const offset = (parsed as OffsetCursorPayload).offset;

    if (!Number.isInteger(offset) || offset < 0) {
      throw new Error('Cursor offset must be a non-negative integer.');
    }

    return offset;
  } catch (error) {
    throw new Error(
      `Invalid cursor "${cursor}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
};

export const encodeOffsetCursor = (offset: number | undefined): string | undefined => {
  if (offset === undefined) {
    return undefined;
  }

  if (!Number.isInteger(offset) || offset < 0) {
    throw new Error(`Offset must be a non-negative integer, got ${String(offset)}.`);
  }

  return Buffer.from(JSON.stringify({ offset }), 'utf8').toString(CURSOR_ENCODING);
};
