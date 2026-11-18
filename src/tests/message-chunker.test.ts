import { strict as assert } from 'node:assert';
import test from 'node:test';

import {
  chunkConversationTurns,
  ChunkProfile,
  ConversationTurn,
} from '../ingestion/chunking/message-chunker';

void test('chunkConversationTurns creates overlapping deterministic chunks', () => {
  const turns: readonly ConversationTurn[] = Array.from({ length: 8 }, (_, index) => ({
    sourceMessageKey: `m${index}`,
    occurredAtIso: new Date(1700000000000 + index * 1000).toISOString(),
    speakerName: 'User',
    text: `turn ${index} ${'word '.repeat(30)}`,
    charStart: index * 100,
    charEnd: index * 100 + 80,
  }));

  const profile: ChunkProfile = {
    profileKey: 'test_profile',
    targetTokenCount: 50,
    overlapTokenCount: 20,
    minimumTokenCount: 10,
  };

  const chunks = chunkConversationTurns(turns, [profile]);

  assert.ok(chunks.length >= 2);
  assert.deepEqual(
    chunks.map((chunk) => chunk.chunkIndex),
    chunks.map((_, index) => index),
  );
  assert.ok(chunks.every((chunk) => chunk.profileKey === 'test_profile'));
  assert.ok(chunks.every((chunk) => chunk.charEnd >= chunk.charStart));

  const firstChunkEndIndex = Number.parseInt(
    chunks[0].messageEndKey.replace('m', ''),
    10,
  );
  const secondChunkStartIndex = Number.parseInt(
    chunks[1].messageStartKey.replace('m', ''),
    10,
  );

  assert.ok(secondChunkStartIndex <= firstChunkEndIndex);
});
