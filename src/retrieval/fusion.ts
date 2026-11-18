import { SearchCandidate } from './types';

export interface RrfScoredCandidate {
  readonly candidate: SearchCandidate;
  readonly rrfScore: number;
  readonly bestRank: number;
}

export const reciprocalRankFusion = (options: {
  readonly groups: readonly (readonly SearchCandidate[])[];
  readonly k: number;
}): readonly RrfScoredCandidate[] => {
  if (!Number.isFinite(options.k) || options.k <= 0) {
    throw new Error('RRF k must be a positive number.');
  }

  const scored = options.groups.reduce<
    Map<string, { candidate: SearchCandidate; score: number; bestRank: number }>
  >((accumulator, group) => {
    return group.reduce((innerAccumulator, candidate, index) => {
      const rank = index + 1;
      const increment = 1 / (options.k + rank);
      const existing = innerAccumulator.get(candidate.textChunkId);

      if (existing === undefined) {
        innerAccumulator.set(candidate.textChunkId, {
          candidate,
          score: increment,
          bestRank: rank,
        });

        return innerAccumulator;
      }

      innerAccumulator.set(candidate.textChunkId, {
        candidate: existing.candidate,
        score: existing.score + increment,
        bestRank: Math.min(existing.bestRank, rank),
      });

      return innerAccumulator;
    }, accumulator);
  }, new Map());

  return Array.from(scored.values())
    .map((row) => ({
      candidate: row.candidate,
      rrfScore: row.score,
      bestRank: row.bestRank,
    }))
    .sort((left, right) => {
      if (right.rrfScore !== left.rrfScore) {
        return right.rrfScore - left.rrfScore;
      }

      if (left.candidate.retrieval.distance !== right.candidate.retrieval.distance) {
        return left.candidate.retrieval.distance - right.candidate.retrieval.distance;
      }

      return left.candidate.textChunkId.localeCompare(right.candidate.textChunkId);
    });
};

