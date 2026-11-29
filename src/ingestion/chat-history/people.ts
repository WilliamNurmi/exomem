import { PrismaClient } from '@prisma/client';
import { findActivePrimaryUserId } from '../shared/primary-user';
import { splitIntoBatches } from '../shared/batching';
import { syncRecordIdentityKey, SourceSyncResult } from '../engine';
import { senderMemberships, type ChatHistory, type ChatSource } from './types';

export const isUnavailableAccountLabel = (label: string) =>
  /^(?:deleted account|unknown|whatsapp user)$/iu.test(label.trim());

interface Identity {
  readonly id: string;
  readonly personId: string;
  readonly displayName: string | null;
}
export const resolveChatPeople = async (
  source: ChatSource,
  isPersonHandle: (handle: string) => boolean,
  prisma: PrismaClient,
  sourceId: string,
  history: ChatHistory,
  ownerName: string | undefined,
  dryRun: boolean
) => {
  const existing = await prisma.personIdentity.findMany({
    where: { sourceId },
    select: { id: true, personId: true, displayName: true, externalId: true },
  });
  const identities = new Map<string, Identity>(
    existing.flatMap((row) => (row.externalId ? [[row.externalId, row] as const] : []))
  );
  if (dryRun) return identities;
  const primary = await findActivePrimaryUserId(prisma);
  const handles = new Set([
    source.owner,
    ...history.labels.keys(),
    ...history.members.map((m) => m.handle),
    ...history.events.flatMap((e) => e.sender ?? []),
  ]);
  await [...handles].filter(isPersonHandle).reduce(async (previous, handle) => {
    await previous;
    const name =
      handle === source.owner ? (ownerName ?? 'Me') : (history.labels.get(handle) ?? handle);
    const stored = identities.get(handle);
    const genericLabel = isUnavailableAccountLabel(name);
    if (
      stored &&
      (stored.displayName === name || name === handle || (genericLabel && stored.displayName))
    )
      return;
    const data = { displayName: name, username: handle === source.owner ? null : handle };
    const person =
      handle === source.owner && primary
        ? { connect: { id: primary } }
        : { create: { displayName: name, isPrimaryUser: handle === source.owner } };
    const identity = await prisma.personIdentity.upsert({
      where: { sourceId_externalId: { sourceId, externalId: handle } },
      create: { externalId: handle, source: { connect: { id: sourceId } }, person, ...data },
      update: data,
      select: { id: true, personId: true, displayName: true },
    });
    identities.set(handle, identity);
  }, Promise.resolve());
  return identities;
};
export type Identities = Awaited<ReturnType<typeof resolveChatPeople>>;

export const writeChatParticipants = async (
  source: ChatSource,
  prisma: PrismaClient,
  history: ChatHistory,
  identities: Identities,
  result: SourceSyncResult,
  batchSize: number
) => {
  const members = [
    ...history.members,
    ...history.events.flatMap(senderMemberships),
    ...history.chats.map((chat) => ({ chat: chat.key, handle: source.owner })),
  ];
  const distinct = new Map(members.map((m) => [JSON.stringify([m.chat, m.handle]), m]));
  const collectionRows = [...distinct.values()].flatMap((m) => {
    const collectionId = result.collectionIdByKey[m.chat],
      person = identities.get(m.handle);
    return collectionId && person
      ? [
          {
            collectionId,
            personId: person.personId,
            personIdentityId: person.id,
            roleKey: 'member',
          },
        ]
      : [];
  });
  await splitIntoBatches(collectionRows, batchSize).reduce(async (p, batch) => {
    await p;
    await prisma.collectionMember.createMany({ data: [...batch], skipDuplicates: true });
  }, Promise.resolve());
  const authors = history.events.flatMap((event) => {
    const recordId =
      result.recordIdByIdentityKey[
        syncRecordIdentityKey({ recordTypeKey: event.kind, externalId: event.id })
      ];
    const person = event.sender ? identities.get(event.sender) : undefined;
    return recordId && person
      ? [{ recordId, personId: person.personId, personIdentityId: person.id, roleKey: 'author' }]
      : [];
  });
  await splitIntoBatches(authors, batchSize).reduce(async (p, batch) => {
    await p;
    await prisma.recordParticipant.createMany({ data: [...batch], skipDuplicates: true });
  }, Promise.resolve());
};
