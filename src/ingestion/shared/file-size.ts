// Raw items and media assets store file_size_bytes in a PostgreSQL integer column.
export const storedFileSizeBytes = (size: number): number | null =>
  size <= 2_147_483_647 ? size : null;
