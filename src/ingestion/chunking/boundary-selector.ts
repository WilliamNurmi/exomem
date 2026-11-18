import {
  ChunkBoundarySelectionRequest,
  ChunkBoundarySelector,
} from './types';

export const createMarkdownAwareBoundarySelector = (): ChunkBoundarySelector => ({
  key: 'markdown_aware_v1',
  selectEndUnitIndex: (request): number =>
    selectBestMarkdownBoundary(request),
});

const selectBestMarkdownBoundary = (
  request: ChunkBoundarySelectionRequest,
): number => {
  const candidateIndexes = Array.from(
    {
      length:
        request.candidateEndUnitIndex - request.startUnitIndex + 1,
    },
    (_, index) => request.startUnitIndex + index,
  );

  if (candidateIndexes.length === 0) {
    return request.startUnitIndex;
  }

  const scored = candidateIndexes.map((unitIndex) => ({
    unitIndex,
    score: scoreBoundaryCandidate(request, unitIndex),
  }));

  const best = scored.reduce(
    (accumulator, item) =>
      item.score > accumulator.score ? item : accumulator,
    scored[0],
  );

  return best.unitIndex;
};

const scoreBoundaryCandidate = (
  request: ChunkBoundarySelectionRequest,
  unitIndex: number,
): number => {
  const unit = request.units[unitIndex];
  const text = unit.text;

  const headingScore = /^#{1,6}\s/u.test(text.trimStart()) ? 5 : 0;
  const paragraphBoundaryScore = /\n\s*$/u.test(text) ? 2 : 0;
  const sentenceBoundaryScore = /[.!?]\s*$/u.test(text.trim()) ? 2 : 0;
  const codeFenceScore = text.includes('```') ? 4 : 0;
  const positionWeight =
    (unitIndex - request.startUnitIndex) /
    Math.max(1, request.candidateEndUnitIndex - request.startUnitIndex);

  return (
    headingScore +
    paragraphBoundaryScore +
    sentenceBoundaryScore +
    codeFenceScore +
    positionWeight
  );
};
