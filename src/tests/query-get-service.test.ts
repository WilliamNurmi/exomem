import { ContentModality, PrismaClient } from '@prisma/client';
import { strict as assert } from 'node:assert';
import test from 'node:test';

import { encodePassageRef } from '../query/passage-ref';
import { createGetService } from '../query/get-service';

const RECORD_ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = '22222222-2222-4222-8222-222222222222';
const CHUNK_ID = '33333333-3333-4333-8333-333333333333';

void test('get service returns markdown text only by default for record reads', async () => {
  const prisma = createRecordReadPrisma({
    bodyText: 'hello from transcript',
  });
  const service = createGetService({
    prisma,
  });
  const response = await service({
    target: {
      ref: {
        id: RECORD_ID,
      },
    },
  });

  assert.ok(response.text?.includes('hello from transcript'));
  assert.equal(response.sections, undefined);
  assert.ok(response.resources.recordMarkdownUri.includes(RECORD_ID));
  assert.ok(response.resources.recordMarkdownUri.includes('version=1'));
});

void test('get service format=json returns sections only for record reads', async () => {
  const prisma = createRecordReadPrisma({
    bodyText: 'abcdefghij',
  });
  const service = createGetService({
    prisma,
  });
  const response = await service({
    target: {
      ref: {
        id: RECORD_ID,
      },
    },
    format: 'json',
    maxChars: 5,
  });

  assert.equal(response.text, undefined);
  const sections = response.sections;

  assert.ok(sections !== undefined);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].text, 'abcde');
  assert.ok(response.nextSectionCursor !== undefined);
});

void test('get service enforces debug-only textChunkId mode', async () => {
  const service = createGetService({
    prisma: {} as PrismaClient,
  });

  await assert.rejects(
    () =>
      service({
        target: {
          textChunkId: CHUNK_ID,
        },
      }),
    /debug-only/u,
  );
});

void test('get service deduplicates overlap in chunk-window reads', async () => {
  const prisma = createChunkWindowPrisma({
    chunkText: 'A\nB',
    windowChunks: [
      {
        id: '44444444-4444-4444-8444-444444444444',
        chunkIndex: 9,
        text: 'A\nB',
        sources: [
          {
            sourceUnitKey: 'u1',
            sourceUnitIndex: 0,
            metadata: {
              chunk_text_char_start: 0,
              chunk_text_char_end: 1,
            },
          },
          {
            sourceUnitKey: 'u2',
            sourceUnitIndex: 1,
            metadata: {
              chunk_text_char_start: 2,
              chunk_text_char_end: 3,
            },
          },
        ],
      },
      {
        id: CHUNK_ID,
        chunkIndex: 10,
        text: 'B\nC',
        sources: [
          {
            sourceUnitKey: 'u2',
            sourceUnitIndex: 1,
            metadata: {
              chunk_text_char_start: 0,
              chunk_text_char_end: 1,
            },
          },
          {
            sourceUnitKey: 'u3',
            sourceUnitIndex: 2,
            metadata: {
              chunk_text_char_start: 2,
              chunk_text_char_end: 3,
            },
          },
        ],
      },
    ],
  });
  const service = createGetService({
    prisma,
  });
  const response = await service({
    target: {
      textChunkId: CHUNK_ID,
    },
    includeInternals: true,
    format: 'json',
  });

  const sections = response.sections;

  assert.ok(sections !== undefined);
  assert.equal(sections.length, 1);
  assert.equal(sections[0].text, 'A\nB\nC');
  assert.equal(response.focusPassageRef, sections[0].passageRef);
  assert.ok(response.internals !== undefined);
});

void test('get service opens passageRef and applies section paging to passage windows', async () => {
  const passageRef = encodePassageRef({
    recordId: RECORD_ID,
    recordVersionId: VERSION_ID,
    anchor: {
      textChunkId: CHUNK_ID,
      chunkIndex: 10,
    },
  });
  const prisma = createPassageReadPrisma({
    chunkText: 'abcdefghij',
  });
  const service = createGetService({
    prisma,
  });
  const first = await service({
    target: {
      passageRef,
    },
    format: 'json',
    maxChars: 5,
  });

  assert.equal(first.focusPassageRef, passageRef);
  assert.equal(first.sections?.[0]?.text, 'abcde');
  assert.ok(first.nextSectionCursor !== undefined);
  assert.equal(first.internals, undefined);

  const second = await service({
    target: {
      passageRef,
    },
    format: 'json',
    maxChars: 5,
    sectionCursor: first.nextSectionCursor,
  });

  assert.equal(second.sections?.[0]?.text, 'fghij');
});

const createRecordReadPrisma = (input: {
  readonly bodyText: string;
}): PrismaClient =>
  ({
    record: {
      findFirst: () =>
        Promise.resolve({
          id: RECORD_ID,
          sourceId: 'source-id',
          collectionId: null,
          recordTypeKey: 'messenger_thread_transcript',
          modality: 'TEXT' as ContentModality,
          externalId: 'thread-42',
          occurredAt: new Date('2025-01-01T10:00:00.000Z'),
          sourceOrderKey: '00042',
          metadata: null,
          deletedAt: null,
          currentVersionId: VERSION_ID,
          authorPersonId: null,
          authorIdentityId: null,
          source: {
            key: 'facebook_messenger',
            deletedAt: null,
          },
          collection: null,
        }),
    },
    recordVersion: {
      findUnique: () =>
        Promise.resolve({
          id: VERSION_ID,
          version: 1,
          title: 'Thread Transcript',
          bodyText: input.bodyText,
          languageCode: 'en',
          startAt: null,
          endAt: null,
          durationMs: null,
          localTimezone: null,
          localUtcOffsetMinutes: null,
          metadata: null,
          ingestionRunId: null,
        }),
    },
    recordParticipant: {
      findMany: () => Promise.resolve([]),
    },
  } as unknown as PrismaClient);

const createChunkWindowPrisma = (input: {
  readonly chunkText: string;
  readonly windowChunks: readonly {
    readonly id: string;
    readonly chunkIndex: number;
    readonly text: string;
    readonly sources: readonly {
      readonly sourceUnitKey: string;
      readonly sourceUnitIndex: number;
      readonly metadata: Record<string, unknown>;
    }[];
  }[];
}): PrismaClient =>
  ({
    textChunk: {
      findFirst: () =>
        Promise.resolve({
          id: CHUNK_ID,
          chunkTypeKey: 'message_window',
          profileKey: 'window_200_100',
          chunkIndex: 10,
          recordVersionId: VERSION_ID,
          recordVersion: {
            id: VERSION_ID,
            version: 1,
            title: 'Thread',
            bodyText: input.chunkText,
            languageCode: null,
            startAt: null,
            endAt: null,
            durationMs: null,
            localTimezone: null,
            localUtcOffsetMinutes: null,
            metadata: null,
            ingestionRunId: null,
            record: {
              id: RECORD_ID,
              sourceId: 'source-id',
              collectionId: null,
              recordTypeKey: 'messenger_thread_transcript',
              modality: 'TEXT' as ContentModality,
              externalId: 'thread-42',
              occurredAt: new Date('2025-01-01T10:00:00.000Z'),
              sourceOrderKey: '00010',
              metadata: null,
              deletedAt: null,
              currentVersionId: VERSION_ID,
              authorPersonId: null,
              authorIdentityId: null,
              source: {
                key: 'facebook_messenger',
                deletedAt: null,
              },
              collection: null,
            },
          },
        }),
      findMany: () =>
        Promise.resolve(
          input.windowChunks.map((chunk) => ({
            id: chunk.id,
            chunkTypeKey: 'message_window',
            profileKey: 'window_200_100',
            chunkIndex: chunk.chunkIndex,
            text: chunk.text,
            charStart: 0,
            charEnd: chunk.text.length,
            startMs: BigInt(1735725600000 + chunk.chunkIndex * 1_000),
            endMs: BigInt(1735725600000 + chunk.chunkIndex * 1_000),
            windowGroupKey: 'thread:42:2025-01',
            metadata: {
              window_group_key: 'thread:42:2025-01',
            },
            sources: chunk.sources.map((source) => ({
              sourceRecordVersionId: VERSION_ID,
              sourceUnitKey: source.sourceUnitKey,
              sourceUnitIndex: source.sourceUnitIndex,
              startMs: null,
              endMs: null,
              metadata: source.metadata,
            })),
          })),
        ),
    },
    recordParticipant: {
      findMany: () => Promise.resolve([]),
    },
  } as unknown as PrismaClient);

const createPassageReadPrisma = (input: {
  readonly chunkText: string;
}): PrismaClient =>
  ({
    record: {
      findFirst: () =>
        Promise.resolve({
          id: RECORD_ID,
          sourceId: 'source-id',
          collectionId: null,
          recordTypeKey: 'messenger_thread_transcript',
          modality: 'TEXT' as ContentModality,
          externalId: 'thread-42',
          occurredAt: new Date('2025-01-01T10:00:00.000Z'),
          sourceOrderKey: '00042',
          metadata: null,
          deletedAt: null,
          currentVersionId: VERSION_ID,
          authorPersonId: null,
          authorIdentityId: null,
          source: {
            key: 'facebook_messenger',
            deletedAt: null,
          },
          collection: null,
        }),
    },
    recordVersion: {
      findFirst: () =>
        Promise.resolve({
          id: VERSION_ID,
          version: 1,
          title: 'Thread Transcript',
          bodyText: input.chunkText,
          languageCode: 'en',
          startAt: null,
          endAt: null,
          durationMs: null,
          localTimezone: null,
          localUtcOffsetMinutes: null,
          metadata: null,
          ingestionRunId: null,
        }),
    },
    textChunk: {
      findFirst: () =>
        Promise.resolve({
          id: CHUNK_ID,
          chunkTypeKey: 'message_window',
          profileKey: 'window_200_100',
          chunkIndex: 10,
          recordVersionId: VERSION_ID,
          recordVersion: {
            id: VERSION_ID,
            version: 1,
            title: 'Thread Transcript',
            bodyText: input.chunkText,
            languageCode: 'en',
            startAt: null,
            endAt: null,
            durationMs: null,
            localTimezone: null,
            localUtcOffsetMinutes: null,
            metadata: null,
            ingestionRunId: null,
            record: {
              id: RECORD_ID,
              sourceId: 'source-id',
              collectionId: null,
              recordTypeKey: 'messenger_thread_transcript',
              modality: 'TEXT' as ContentModality,
              externalId: 'thread-42',
              occurredAt: new Date('2025-01-01T10:00:00.000Z'),
              sourceOrderKey: '00042',
              metadata: null,
              deletedAt: null,
              currentVersionId: VERSION_ID,
              authorPersonId: null,
              authorIdentityId: null,
              source: {
                key: 'facebook_messenger',
                deletedAt: null,
              },
              collection: null,
            },
          },
        }),
      findMany: () =>
        Promise.resolve([
          {
            id: CHUNK_ID,
            chunkTypeKey: 'message_window',
            profileKey: 'window_200_100',
            chunkIndex: 10,
            text: input.chunkText,
            charStart: 0,
            charEnd: input.chunkText.length,
            startMs: BigInt(1735725600000),
            endMs: BigInt(1735725600000),
            windowGroupKey: 'thread:42:2025-01',
            metadata: {
              window_group_key: 'thread:42:2025-01',
            },
            sources: [
              {
                sourceRecordVersionId: VERSION_ID,
                sourceUnitKey: 'u1',
                sourceUnitIndex: 0,
                startMs: null,
                endMs: null,
                metadata: {
                  chunk_text_char_start: 0,
                  chunk_text_char_end: input.chunkText.length,
                },
              },
            ],
          },
        ]),
    },
    recordParticipant: {
      findMany: () => Promise.resolve([]),
    },
  } as unknown as PrismaClient);
