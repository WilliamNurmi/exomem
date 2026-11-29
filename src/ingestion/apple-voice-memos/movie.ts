import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

interface Range {
  readonly start: number;
  readonly end: number;
}

interface Atom extends Range {
  readonly type: string;
}

const malformed = () =>
  new Error('Invalid QuickTime atom. Make a fresh copy of the complete Voice Memos audio file.');

const bytes = (fd: number, start: number, size: number): Buffer => {
  const buffer = Buffer.alloc(size);
  if (readSync(fd, buffer, 0, size, start) !== size) throw malformed();
  return buffer;
};

function* atoms(fd: number, parent: Range): Generator<Atom> {
  // The next sibling starts at the variable-sized end of the current atom.
  let mutatingOffset = parent.start;
  while (mutatingOffset < parent.end) {
    const remaining = parent.end - mutatingOffset;
    if (remaining < 8) throw malformed();
    const header = bytes(fd, mutatingOffset, 8);
    const size32 = header.readUInt32BE(0);
    const headerSize = size32 === 1 ? 16 : 8;
    if (remaining < headerSize) throw malformed();
    const size =
      size32 === 1
        ? Number(bytes(fd, mutatingOffset + 8, 8).readBigUInt64BE())
        : size32 || remaining;
    if (size < headerSize || size > remaining) throw malformed();
    yield {
      type: header.toString('latin1', 4),
      start: mutatingOffset + headerSize,
      end: mutatingOffset + size,
    };
    mutatingOffset += size;
  }
}

const keyedTranscript = (fd: number, meta: Atom): Range | undefined => {
  if (meta.end - meta.start < 4) throw malformed();
  // ISO metadata has a version/flags word. QuickTime metadata starts directly with its children.
  const prefix = bytes(fd, meta.start, 4).readUInt32BE() === 0 ? 4 : 0;
  const children = [...atoms(fd, { start: meta.start + prefix, end: meta.end })];
  const keys = children.find((child) => child.type === 'keys');
  const list = children.find((child) => child.type === 'ilst');
  if (!keys || !list) return undefined;
  if (keys.end - keys.start < 8) throw malformed();
  const name = 'com.apple.VoiceMemos.tsrp';
  const index = [...atoms(fd, { start: keys.start + 8, end: keys.end })].findIndex(
    (key) =>
      key.type === 'mdta' &&
      key.end - key.start === name.length &&
      bytes(fd, key.start, name.length).toString() === name
  );
  if (index === -1) return undefined;
  const item = [...atoms(fd, list)].find(
    (atom) => Buffer.from(atom.type, 'latin1').readUInt32BE() === index + 1
  );
  const data = item && [...atoms(fd, item)].find((atom) => atom.type === 'data');
  if (!data || data.end - data.start < 8) throw malformed();
  return { start: data.start + 8, end: data.end };
};

const findTranscript = (fd: number, parent: Atom): Range | undefined => {
  for (const child of atoms(fd, parent)) {
    if (parent.type === 'udta' && child.type === 'tsrp') return child;
    if (child.type === 'meta') {
      const transcript = keyedTranscript(fd, child);
      if (transcript) return transcript;
    }
    const nested =
      (parent.type === 'moov' && child.type === 'trak') ||
      (parent.type === 'trak' && child.type === 'mdia') ||
      (child.type === 'udta' && parent.type !== 'udta');
    if (nested) {
      const transcript = findTranscript(fd, child);
      if (transcript) return transcript;
    }
  }
  return undefined;
};

export const readEmbeddedTranscript = (file: string): string | undefined => {
  const fd = openSync(file, 'r');
  try {
    const roots = atoms(fd, { start: 0, end: fstatSync(fd).size });
    for (const root of roots) {
      if (root.type !== 'moov') continue;
      const range = findTranscript(fd, root);
      if (!range) return undefined;
      const length = range.end - range.start;
      if (length > 64 * 1024 * 1024) throw malformed();
      return bytes(fd, range.start, length).toString('utf8');
    }
    throw malformed();
  } finally {
    closeSync(fd);
  }
};
