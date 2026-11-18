import { createHash } from 'node:crypto';

export const sha256Hex = (value: string): string =>
  createHash('sha256').update(value).digest('hex');

// Matches Postgres md5(text) over the same UTF-8 bytes, so stored-vs-desired
// chunk fingerprints can be computed on either side of the wire.
export const md5Hex = (value: string): string =>
  createHash('md5').update(value, 'utf8').digest('hex');
