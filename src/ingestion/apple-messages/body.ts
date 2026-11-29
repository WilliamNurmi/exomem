const APPLE_EPOCH_OFFSET_MS = Date.UTC(2001, 0, 1);
// message.date is seconds since 2001 on old macOS and nanoseconds since High Sierra.
const NANOSECOND_DATE_THRESHOLD = 1_000_000_000_000n;

export const appleDateToUnixMs = (appleDate: bigint): number =>
  APPLE_EPOCH_OFFSET_MS +
  (appleDate > NANOSECOND_DATE_THRESHOLD || appleDate < -NANOSECOND_DATE_THRESHOLD
    ? Number(appleDate / 1_000_000n)
    : Number(appleDate) * 1000);

// Since macOS Ventura most rows keep their text only in attributedBody, an
// NSAttributedString typedstream: "NSString", a short preamble ending in '+',
// a length (one byte, or 0x81 + uint16 LE, or 0x82 + uint32 LE), then UTF-8.
const NS_STRING_MARKER = Buffer.from('NSString');
const PREAMBLE_END_BYTE = 0x2b;
const PREAMBLE_SEARCH_BYTES = 12;
const UINT16_LENGTH_MARKER = 0x81;
const UINT32_LENGTH_MARKER = 0x82;

export const decodeAttributedBody = (attributedBody: Uint8Array | null): string | undefined => {
  if (attributedBody === null) {
    return undefined;
  }

  const buffer = Buffer.from(attributedBody);
  const markerIndex = buffer.indexOf(NS_STRING_MARKER);

  if (markerIndex < 0) {
    return undefined;
  }

  const searchStart = markerIndex + NS_STRING_MARKER.length;
  const preambleEnd = buffer
    .subarray(searchStart, searchStart + PREAMBLE_SEARCH_BYTES)
    .indexOf(PREAMBLE_END_BYTE);

  if (preambleEnd < 0) {
    return undefined;
  }

  const lengthIndex = searchStart + preambleEnd + 1;
  if (lengthIndex >= buffer.length) return undefined;
  const lengthByte = buffer.readUInt8(lengthIndex);
  const extra =
    lengthByte === UINT16_LENGTH_MARKER ? 2 : lengthByte === UINT32_LENGTH_MARKER ? 4 : 0;
  if (lengthIndex + extra >= buffer.length) return undefined;
  const [length, textStart] =
    lengthByte === UINT16_LENGTH_MARKER
      ? [buffer.readUInt16LE(lengthIndex + 1), lengthIndex + 3]
      : lengthByte === UINT32_LENGTH_MARKER
        ? [buffer.readUInt32LE(lengthIndex + 1), lengthIndex + 5]
        : [lengthByte, lengthIndex + 1];

  return textStart + length <= buffer.length
    ? buffer.subarray(textStart, textStart + length).toString('utf8')
    : undefined;
};
