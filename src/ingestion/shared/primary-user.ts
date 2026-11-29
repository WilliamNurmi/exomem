import { Prisma, PrismaClient } from '@prisma/client';

type PersonReader = Pick<PrismaClient, 'person'> | Prisma.TransactionClient;

// The primary user is a single person across sources and dumps; ingesters
// attach new primary-flagged identities to this person instead of creating a
// duplicate (the people_single_primary_user_guard index forbids two).
export const findActivePrimaryUserId = async (prisma: PersonReader): Promise<string | null> => {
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

/** An export can identify its owner after earlier imports already attributed records to this identity. */
export async function associateIdentityWithPrimaryUser(
  prisma: PrismaClient,
  identity: { readonly id: string; readonly personId: string }
): Promise<string> {
  return prisma.$transaction(
    async (tx) => {
      const primary = await findActivePrimaryUserId(tx);
      if (primary === identity.personId) return primary;
      if (primary === null) {
        await tx.person.update({ where: { id: identity.personId }, data: { isPrimaryUser: true } });
        return identity.personId;
      }

      await tx.personIdentity.update({ where: { id: identity.id }, data: { personId: primary } });
      await tx.record.updateMany({
        where: { authorIdentityId: identity.id },
        data: { authorPersonId: primary },
      });
      // Several source identities can belong to the owner in the same conversation.
      // Keep the existing membership when transferring a second identity for the same role.
      await tx.$executeRaw`DELETE FROM collection_members old USING collection_members owner
      WHERE old.person_identity_id=${identity.id}::uuid AND old.person_id<>${primary}::uuid
        AND owner.collection_id=old.collection_id AND owner.role_key=old.role_key AND owner.person_id=${primary}::uuid`;
      await tx.collectionMember.updateMany({
        where: { personIdentityId: identity.id },
        data: { personId: primary },
      });
      await tx.$executeRaw`DELETE FROM record_participants old USING record_participants owner
      WHERE old.person_identity_id=${identity.id}::uuid AND old.person_id<>${primary}::uuid
        AND owner.record_id=old.record_id AND owner.role_key=old.role_key AND owner.person_id=${primary}::uuid`;
      await tx.recordParticipant.updateMany({
        where: { personIdentityId: identity.id },
        data: { personId: primary },
      });
      await tx.person.updateMany({
        where: {
          id: identity.personId,
          isPrimaryUser: false,
          deletedAt: null,
          personIdentities: { none: {} },
          authoredRecords: { none: {} },
          collectionMembers: { none: {} },
          recordParticipants: { none: {} },
        },
        data: { deletedAt: new Date() },
      });
      return primary;
    },
    { timeout: 120_000, maxWait: 30_000 }
  );
}
