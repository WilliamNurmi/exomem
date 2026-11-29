// Meta JSON can spell each UTF-8 byte as a Latin-1 character. A byte such as A0
// can be part of an emoji, so decode before trimming or collapsing whitespace.
export function decodeMetaText(value: string): string {
  const bytes = Buffer.from(value, 'latin1');
  if (bytes.toString('latin1') !== value) return value;
  const decoded = bytes.toString('utf8');
  return Buffer.from(decoded, 'utf8').equals(bytes) ? decoded : value;
}
