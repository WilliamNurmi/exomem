import { isAbsolute, resolve } from 'path';

export const REPOSITORY_ROOT = resolve(__dirname, '../..');

export const resolveRepositoryPath = (value: string): string =>
  isAbsolute(value) ? value : resolve(REPOSITORY_ROOT, value);
