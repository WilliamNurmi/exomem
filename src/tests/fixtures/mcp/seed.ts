import { ContentModality, Prisma, PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';

import { assertScratchDatabase } from '../../support/scratch-database';

export interface SeedSourceRow {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly categoryKey: string;
}

export interface SeedCollectionRow {
  readonly id: string;
  readonly sourceId: string;
  readonly collectionTypeKey: string;
  readonly externalId?: string;
  readonly externalPath?: string;
  readonly title?: string;
}

export interface SeedPersonRow {
  readonly id: string;
  readonly displayName?: string;
  readonly isPrimaryUser?: boolean;
}

export interface SeedPersonIdentityRow {
  readonly id: string;
  readonly personId: string;
  readonly sourceId: string;
  readonly externalId?: string;
  readonly username?: string;
  readonly displayName?: string;
  readonly profileUrl?: string;
}

export interface SeedCollectionMemberRow {
  readonly id: string;
  readonly collectionId: string;
  readonly personId: string;
  readonly personIdentityId?: string;
  readonly roleKey: string;
}

export interface SeedRecordRow {
  readonly id: string;
  readonly sourceId: string;
  readonly collectionId?: string;
  readonly recordTypeKey: string;
  readonly modality: ContentModality;
  readonly externalId?: string;
  readonly occurredAt?: Date;
  readonly sourceOrderKey?: string;
  readonly currentVersionId: string;
}

export interface SeedRecordVersionRow {
  readonly id: string;
  readonly recordId: string;
  readonly version: number;
  readonly title?: string;
  readonly bodyText?: string;
  readonly startAt?: Date;
  readonly endAt?: Date;
}

export interface SeedRecordParticipantRow {
  readonly id: string;
  readonly recordId: string;
  readonly personId: string;
  readonly personIdentityId?: string;
  readonly roleKey: string;
}

export interface SeedRecordRelationRow {
  readonly id: string;
  readonly fromRecordId: string;
  readonly toRecordId: string;
  readonly relationTypeKey: string;
  readonly metadata?: Prisma.InputJsonValue;
}

export interface SeedTextChunkRow {
  readonly id: string;
  readonly recordVersionId: string;
  readonly chunkTypeKey: string;
  readonly profileKey: string;
  readonly chunkIndex: number;
  readonly text: string;
  readonly windowGroupKey?: string;
  readonly windowGroupOrder?: number;
}

export interface SeedTextChunkSourceRow {
  readonly id: string;
  readonly textChunkId: string;
  readonly sourceRecordVersionId: string;
  readonly sourceUnitKey: string;
  readonly sourceUnitIndex: number;
  readonly charStart?: number;
  readonly charEnd?: number;
  readonly startMs?: bigint;
  readonly endMs?: bigint;
  readonly metadata?: Prisma.InputJsonValue;
}

export interface SeedEmbeddingRow {
  readonly id?: string;
  readonly textChunkId: string;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly chunkTypeKey: string;
  readonly profileKey: string;
  readonly embeddingHalfvecLiteral: string;
}

export interface SeedMcpFixtureInput {
  readonly sources: readonly SeedSourceRow[];
  readonly people?: readonly SeedPersonRow[];
  readonly personIdentities?: readonly SeedPersonIdentityRow[];
  readonly collections: readonly SeedCollectionRow[];
  readonly collectionMembers?: readonly SeedCollectionMemberRow[];
  readonly records: readonly SeedRecordRow[];
  readonly recordVersions: readonly SeedRecordVersionRow[];
  readonly recordParticipants?: readonly SeedRecordParticipantRow[];
  readonly recordRelations?: readonly SeedRecordRelationRow[];
  readonly textChunks: readonly SeedTextChunkRow[];
  readonly textChunkSources?: readonly SeedTextChunkSourceRow[];
  readonly embeddings?: readonly SeedEmbeddingRow[];
}

export const seedMcpFixture = async (
  prisma: PrismaClient,
  input: SeedMcpFixtureInput,
): Promise<void> => {
  await assertScratchDatabase(prisma);

  await prisma.$transaction(async (tx) => {
    await tx.source.createMany({
      data: input.sources.map((row) => ({
        id: row.id,
        key: row.key,
        name: row.name,
        categoryKey: row.categoryKey,
      })),
      skipDuplicates: true,
    });

    await tx.collection.createMany({
      data: input.collections.map((row) => ({
        id: row.id,
        sourceId: row.sourceId,
        collectionTypeKey: row.collectionTypeKey,
        externalId: row.externalId ?? null,
        externalPath: row.externalPath ?? null,
        title: row.title ?? null,
      })),
      skipDuplicates: true,
    });

    await tx.person.createMany({
      data: (input.people ?? []).map((row) => ({
        id: row.id,
        displayName: row.displayName ?? null,
        isPrimaryUser: row.isPrimaryUser ?? false,
      })),
      skipDuplicates: true,
    });

    await tx.personIdentity.createMany({
      data: (input.personIdentities ?? []).map((row) => ({
        id: row.id,
        personId: row.personId,
        sourceId: row.sourceId,
        externalId: row.externalId ?? null,
        username: row.username ?? null,
        displayName: row.displayName ?? null,
        profileUrl: row.profileUrl ?? null,
      })),
      skipDuplicates: true,
    });

    await tx.collectionMember.createMany({
      data: (input.collectionMembers ?? []).map((row) => ({
        id: row.id,
        collectionId: row.collectionId,
        personId: row.personId,
        personIdentityId: row.personIdentityId ?? null,
        roleKey: row.roleKey,
      })),
      skipDuplicates: true,
    });

    await tx.record.createMany({
      data: input.records.map((row) => ({
        id: row.id,
        sourceId: row.sourceId,
        collectionId: row.collectionId ?? null,
        recordTypeKey: row.recordTypeKey,
        modality: row.modality,
        externalId: row.externalId ?? null,
        occurredAt: row.occurredAt ?? null,
        sourceOrderKey: row.sourceOrderKey ?? null,
        currentVersionId: null,
      })),
      skipDuplicates: true,
    });

    await tx.recordVersion.createMany({
      data: input.recordVersions.map((row) => ({
        id: row.id,
        recordId: row.recordId,
        version: row.version,
        title: row.title ?? null,
        bodyText: row.bodyText ?? null,
        startAt: row.startAt ?? null,
        endAt: row.endAt ?? null,
      })),
      skipDuplicates: true,
    });

    await input.records.reduce<Promise<void>>(async (promise, row) => {
      await promise;
      await tx.record.updateMany({
        where: {
          id: row.id,
        },
        data: {
          currentVersionId: row.currentVersionId,
        },
      });
    }, Promise.resolve());

    await tx.recordParticipant.createMany({
      data: (input.recordParticipants ?? []).map((row) => ({
        id: row.id,
        recordId: row.recordId,
        personId: row.personId,
        personIdentityId: row.personIdentityId ?? null,
        roleKey: row.roleKey,
      })),
      skipDuplicates: true,
    });

    await tx.recordRelation.createMany({
      data: (input.recordRelations ?? []).map((row) => ({
        id: row.id,
        fromRecordId: row.fromRecordId,
        toRecordId: row.toRecordId,
        relationTypeKey: row.relationTypeKey,
        ...(row.metadata === undefined
          ? {}
          : {
              metadata: row.metadata,
            }),
      })),
      skipDuplicates: true,
    });

    await tx.textChunk.createMany({
      data: input.textChunks.map((row) => ({
        id: row.id,
        recordVersionId: row.recordVersionId,
        chunkTypeKey: row.chunkTypeKey,
        profileKey: row.profileKey,
        chunkingVersion: 'fixture_v1',
        chunkIndex: row.chunkIndex,
        windowGroupKey: row.windowGroupKey ?? null,
        windowGroupOrder: row.windowGroupOrder ?? null,
        text: row.text,
      })),
      skipDuplicates: true,
    });

    await tx.textChunkSource.createMany({
      data: (input.textChunkSources ?? []).map((row) => ({
        id: row.id,
        textChunkId: row.textChunkId,
        sourceRecordVersionId: row.sourceRecordVersionId,
        sourceUnitKey: row.sourceUnitKey,
        sourceUnitIndex: row.sourceUnitIndex,
        charStart: row.charStart ?? null,
        charEnd: row.charEnd ?? null,
        startMs: row.startMs ?? null,
        endMs: row.endMs ?? null,
        ...(row.metadata === undefined
          ? {}
          : {
              metadata: row.metadata,
            }),
      })),
      skipDuplicates: true,
    });

    await seedManualEmbeddings(tx, input.embeddings ?? []);
  });
};

export const seedManualEmbeddings = async (
  prisma: {
    readonly $executeRawUnsafe: PrismaClient['$executeRawUnsafe'];
  },
  rows: readonly SeedEmbeddingRow[],
): Promise<void> => {
  await rows.reduce<Promise<void>>(async (promise, row) => {
    await promise;
    const embeddingId = row.id ?? randomUUID();
    await prisma.$executeRawUnsafe(
      `
        INSERT INTO chunk_embeddings (
          id,
          text_chunk_id,
          model_key,
          dimensions,
          chunk_type_key,
          profile_key,
          embedding
        )
        VALUES ($1::uuid, $2::uuid, $3::text, $4::int, $5::text, $6::text, $7::halfvec)
        ON CONFLICT (text_chunk_id, model_key) DO NOTHING
      `,
      embeddingId,
      row.textChunkId,
      row.modelKey,
      row.dimensions,
      row.chunkTypeKey,
      row.profileKey,
      row.embeddingHalfvecLiteral,
    );
  }, Promise.resolve());
};
