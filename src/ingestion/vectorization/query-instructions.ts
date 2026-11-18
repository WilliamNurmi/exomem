export const HARRIER_OSS_06B_MODEL_KEY = 'microsoft/harrier-oss-v1-0.6b';

export const DEFAULT_RETRIEVAL_QUERY_INSTRUCTION =
  'Given a personal memory search query, retrieve relevant passages from messages and notes that answer the query';

export const DEFAULT_MESSENGER_QUERY_INSTRUCTION =
  'Given a personal chat history search query, retrieve relevant message passages that answer the query';

export const resolveDefaultQueryInstructionForModel = (
  modelKey: string,
): string | undefined =>
  modelKey === HARRIER_OSS_06B_MODEL_KEY
    ? DEFAULT_RETRIEVAL_QUERY_INSTRUCTION
    : undefined;

export const formatInstructionalQuery = (input: {
  readonly instruction: string;
  readonly query: string;
}): string => {
  const instruction = normalizeQueryInstruction(input.instruction);

  if (instruction === undefined) {
    throw new Error('Query instruction must be a non-empty sentence.');
  }

  return `Instruct: ${instruction}\nQuery: ${input.query}`;
};

export const normalizeQueryInstruction = (
  value: string | undefined,
): string | undefined => {
  const trimmed = value?.trim() ?? '';

  return trimmed.length === 0 ? undefined : trimmed;
};
