import { estimateTokenCount } from '../shared/token-estimation';

export interface ChunkProfile {
  readonly profileKey: string;
  readonly targetTokenCount: number;
  readonly overlapTokenCount: number;
  readonly minimumTokenCount: number;
}

export interface ConversationTurn {
  readonly sourceMessageKey: string;
  readonly occurredAtIso: string;
  readonly speakerName: string;
  readonly text: string;
  readonly charStart: number;
  readonly charEnd: number;
}

export interface ChunkedConversationText {
  readonly profileKey: string;
  readonly chunkIndex: number;
  readonly text: string;
  readonly tokenCount: number;
  readonly charStart: number;
  readonly charEnd: number;
  readonly messageStartKey: string;
  readonly messageEndKey: string;
  readonly messageCount: number;
}

export const DEFAULT_CHUNK_PROFILES: readonly ChunkProfile[] = [
  {
    profileKey: 'window_200_100',
    targetTokenCount: 200,
    overlapTokenCount: 100,
    minimumTokenCount: 40,
  },
  {
    profileKey: 'window_400_200',
    targetTokenCount: 400,
    overlapTokenCount: 200,
    minimumTokenCount: 80,
  },
];

export const chunkConversationTurns = (
  turns: readonly ConversationTurn[],
  profiles: readonly ChunkProfile[],
): readonly ChunkedConversationText[] => {
  if (turns.length === 0) {
    return [];
  }

  const turnLines = turns.map(renderTurnLine);
  const turnTokenCounts = turnLines.map(estimateTokenCount);
  const cumulativeTokenCounts = buildCumulativeTokenCounts(turnTokenCounts);

  return profiles.flatMap((profile) =>
    buildChunksForProfile(
      turns,
      turnLines,
      turnTokenCounts,
      cumulativeTokenCounts,
      profile,
    ),
  );
};

const buildChunksForProfile = (
  turns: readonly ConversationTurn[],
  turnLines: readonly string[],
  turnTokenCounts: readonly number[],
  cumulativeTokenCounts: readonly number[],
  profile: ChunkProfile,
): readonly ChunkedConversationText[] => {
  const chunks: ChunkedConversationText[] = [];

  // Mutating cursor indices are required for linear chunking on very large threads.
  let mutatingStartTurnIndex = 0;
  let mutatingChunkIndex = 0;

  while (mutatingStartTurnIndex < turns.length) {
    const endTurnIndex = selectEndTurnIndex(
      turnTokenCounts,
      profile,
      mutatingStartTurnIndex,
    );
    const chunkText = turnLines
      .slice(mutatingStartTurnIndex, endTurnIndex + 1)
      .join('\n');
    const chunkTokenCount =
      cumulativeTokenCounts[endTurnIndex + 1] -
      cumulativeTokenCounts[mutatingStartTurnIndex];
    const shouldKeep =
      chunkTokenCount >= profile.minimumTokenCount || endTurnIndex === turns.length - 1;

    if (shouldKeep) {
      chunks.push({
        profileKey: profile.profileKey,
        chunkIndex: mutatingChunkIndex,
        text: chunkText,
        tokenCount: chunkTokenCount,
        charStart: turns[mutatingStartTurnIndex].charStart,
        charEnd: turns[endTurnIndex].charEnd,
        messageStartKey: turns[mutatingStartTurnIndex].sourceMessageKey,
        messageEndKey: turns[endTurnIndex].sourceMessageKey,
        messageCount: endTurnIndex - mutatingStartTurnIndex + 1,
      });
      mutatingChunkIndex += 1;
    }

    if (endTurnIndex >= turns.length - 1) {
      break;
    }

    const overlapStartIndex = selectOverlapStartIndex(
      turnTokenCounts,
      profile,
      endTurnIndex,
    );
    mutatingStartTurnIndex = Math.max(mutatingStartTurnIndex + 1, overlapStartIndex);
  }

  return chunks;
};

const selectEndTurnIndex = (
  turnTokenCounts: readonly number[],
  profile: ChunkProfile,
  startTurnIndex: number,
): number => {
  if (startTurnIndex >= turnTokenCounts.length - 1) {
    return turnTokenCounts.length - 1;
  }

  // Mutating counters avoid recursive stack growth for long threads.
  let mutatingIndex = startTurnIndex;
  let mutatingTokenTotal = 0;

  while (mutatingIndex < turnTokenCounts.length - 1) {
    mutatingTokenTotal += turnTokenCounts[mutatingIndex];

    if (mutatingTokenTotal >= profile.targetTokenCount) {
      return mutatingIndex;
    }

    mutatingIndex += 1;
  }

  return turnTokenCounts.length - 1;
};

const selectOverlapStartIndex = (
  turnTokenCounts: readonly number[],
  profile: ChunkProfile,
  fromTurnIndex: number,
): number => {
  if (fromTurnIndex <= 0) {
    return 0;
  }

  // Mutating counters avoid recursive stack growth for long threads.
  let mutatingIndex = fromTurnIndex;
  let mutatingTokenTotal = 0;

  while (mutatingIndex > 0) {
    mutatingTokenTotal += turnTokenCounts[mutatingIndex];

    if (mutatingTokenTotal >= profile.overlapTokenCount) {
      return mutatingIndex;
    }

    mutatingIndex -= 1;
  }

  return 0;
};

const buildCumulativeTokenCounts = (
  tokenCounts: readonly number[],
): readonly number[] =>
  tokenCounts.reduce<number[]>((accumulator, tokenCount) => {
    accumulator.push(accumulator[accumulator.length - 1] + tokenCount);

    return accumulator;
  }, [0]);

const renderTurnLine = (turn: ConversationTurn): string =>
  `${turn.speakerName}: ${turn.text}`;
