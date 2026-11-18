import { estimateTokenCount } from '../shared/token-estimation';

import { TokenCounter } from './types';

export const ESTIMATED_TOKEN_COUNTER_STAMP = {
  tokenCounterMode: 'heuristic',
  tokenCounterKey: 'heuristic_v1',
} as const;

export const createEstimatedTokenCounter = (
  key: string = ESTIMATED_TOKEN_COUNTER_STAMP.tokenCounterKey,
): TokenCounter => ({
  key,
  countTokens: (text: string): number => estimateTokenCount(text),
});
