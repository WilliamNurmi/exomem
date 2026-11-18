import {
  LEXICAL_MATCH_KIND_TIER_SCORES,
  LEXICAL_PIN_THRESHOLD,
} from './lexical-search';
import type { SearchScoringGuide } from './types';

export const semanticScoreFromCosineDistance = (cosineDistance: number): number =>
  1 / (1 + cosineDistance);

export const SEARCH_SCORING_GUIDE: SearchScoringGuide = {
  semantic: {
    formula:
      'score.semantic = 1 / (1 + cosineDistance(queryEmbedding, chunkEmbedding))',
    interpretation:
      'Not raw cosine similarity: 1.0 means identical embedding direction, 0.5 means orthogonal, and the floor 1/3 means opposite. Recover cosineSimilarity = 2 - 1/semantic when calibrating against cosine-based expectations.',
    observedBands:
      'Heuristic bands observed with the default embedding model on a notes vault: clearly-irrelevant hits sit around 0.69-0.71, decent matches around 0.74+, strong matches around 0.78+.',
    noRealHitHint:
      'When the best semantic score stays below roughly 0.72 and no lexical match fired, treat the query as a probable miss: stop paging and re-frame instead, for example by quoting remembered content verbatim.',
  },
  lexical: {
    description:
      'score.lexical is the tier score of the best lexical match and score.matchKind names that tier, so exact lookups (exact_title, exact_alias, exact_external_id, exact_phrase) are distinguishable from mere similarity. word_match scores a range up to its cap. Tiers at or above pinThreshold pin the hit above fusion-ranked results in hybrid mode. A hit without matchKind matched only semantically.',
    matchKindTierScores: LEXICAL_MATCH_KIND_TIER_SCORES,
    pinThreshold: LEXICAL_PIN_THRESHOLD,
  },
  hybrid: {
    description:
      'score.hybrid is reciprocal-rank fusion over the semantic and lexical candidate lists, scaled so rank 1 in both lists is 1.0; it orders non-pinned hits. Hits with score.pinned=true rank above every fusion-ranked hit by their lexical tier and intentionally carry no hybrid value - compare pinned hits by score.lexical, not against hybrid values below them.',
  },
};
