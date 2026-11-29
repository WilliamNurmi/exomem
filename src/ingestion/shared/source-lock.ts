import { PrismaClient } from '@prisma/client';

// The engine commits in batches. A separate connection serializes planning, version
// allocation and activation across imports of the same source.
export const withSourceIngestLock = async <T>(
  createClient: () => PrismaClient,
  sourceId: string,
  sourceName: string,
  work: () => Promise<T>
): Promise<T> => {
  const client = createClient();
  try {
    return await client.$transaction(
      async (lock) => {
        const [state] = await lock.$queryRaw<
          { locked: boolean }[]
        >`SELECT pg_try_advisory_xact_lock(hashtextextended(${sourceId}::text,0)) AS locked`;
        if (!state.locked)
          throw new Error(`Another ${sourceName} ingest is running. Retry after it finishes.`);
        return work();
      },
      { maxWait: 30_000, timeout: 24 * 60 * 60 * 1000 }
    );
  } finally {
    await client.$disconnect();
  }
};
