import type { ChatReaction } from '../chat-history/reactions';

interface Field {
  readonly tag: number;
  readonly value: number | Uint8Array;
}

function fields(bytes: unknown): readonly Field[] | undefined {
  if (!(bytes instanceof Uint8Array)) return undefined;
  // A single cursor advances over complete protobuf fields, including unknown siblings.
  let mutatingOffset = 0;
  function varint() {
    let mutatingValue = 0;
    for (let shift = 0; shift < 70 && mutatingOffset < bytesView.length; shift += 7) {
      const byte = bytesView[mutatingOffset++];
      mutatingValue += (byte & 127) * 2 ** shift;
      if (byte < 128) return mutatingValue;
    }
    return NaN;
  }
  const bytesView = bytes;
  const result: Field[] = [];
  while (mutatingOffset < bytes.length) {
    const key = varint(),
      tag = Math.floor(key / 8),
      wire = key % 8;
    if (!Number.isSafeInteger(tag) || tag < 1) return undefined;
    if (wire === 0) {
      const value = varint();
      if (!Number.isFinite(value)) return undefined;
      result.push({ tag, value });
    } else {
      const size = wire === 2 ? varint() : wire === 1 ? 8 : wire === 5 ? 4 : NaN;
      if (!Number.isSafeInteger(size) || size > bytes.length - mutatingOffset) return undefined;
      if (wire === 2)
        result.push({ tag, value: bytes.subarray(mutatingOffset, mutatingOffset + size) });
      mutatingOffset += size;
    }
  }
  return result;
}

const text = (value: unknown) => {
  if (!(value instanceof Uint8Array)) return undefined;
  const decoded = Buffer.from(value).toString('utf8');
  return decoded && ![...decoded].some((c) => c.charCodeAt(0) < 32 || c === '\uFFFD')
    ? decoded
    : undefined;
};

export const quotedStanzas = (metadata: unknown): string[] => {
  // Older databases can append opaque bytes after a complete leading quote field.
  const leading =
    metadata instanceof Uint8Array &&
    metadata[0] === 0x2a &&
    metadata[1] < 128 &&
    metadata.length >= 2 + metadata[1]
      ? [{ tag: 5, value: metadata.subarray(2, 2 + metadata[1]) }]
      : [];
  return (fields(metadata) ?? leading).flatMap(({ tag, value }) => {
    const id = tag === 5 && text(value);
    return id && /^[\x21-\x7e]+$/u.test(id) ? [id] : [];
  });
};

export function receiptReactions(blob: unknown) {
  const wrappers = fields(blob)?.filter((f) => f.tag === 7);
  if (!wrappers?.length) return { complete: false, reactions: [] };
  const reactions: ChatReaction[] = [];
  // An unrecognised entry prevents an omitted actor from being interpreted as a removal.
  let mutatingComplete = true;
  wrappers.forEach((wrapper) => {
    const entries = fields(wrapper.value);
    if (!entries) mutatingComplete = false;
    entries?.forEach(({ tag, value }) => {
      const entry = fields(value);
      const emojiTag = tag === 1 ? 3 : tag === 2 ? 2 : undefined;
      const emoji = emojiTag && text(entry?.find((f) => f.tag === emojiTag)?.value);
      if (!emojiTag || !emoji) {
        mutatingComplete = false;
        return;
      }
      const actor = tag === 1 ? text(entry?.find((f) => f.tag === 2)?.value) : undefined;
      const time = entry?.find((f) => f.tag === emojiTag + 1)?.value;
      const at =
        typeof time === 'number' && time > 0 && time <= 8.64e15
          ? new Date(time).toISOString()
          : null;
      reactions.push({ emoji, actor: actor ?? null, actorKey: actor ?? null, at });
    });
  });
  return { complete: mutatingComplete, reactions };
}
