import { Prisma, PrismaClient } from '@prisma/client';

type PersonReader = Pick<PrismaClient, 'person'> | Prisma.TransactionClient;

// The primary user is a single person across sources and dumps; ingesters
// attach new primary-flagged identities to this person instead of creating a
// duplicate (the people_single_primary_user_guard index forbids two).
export const findActivePrimaryUserId = async (
  prisma: PersonReader,
): Promise<string | null> => {
  const primary = await prisma.person.findFirst({
    where: {
      isPrimaryUser: true,
      deletedAt: null,
    },
    select: {
      id: true,
    },
  });

  return primary?.id ?? null;
};
