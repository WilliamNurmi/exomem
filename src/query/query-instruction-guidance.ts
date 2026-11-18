import type { QueryInstructionGuide } from './types';

export const QUERY_INSTRUCTION_GUIDE: QueryInstructionGuide = {
  pattern:
    'Retrieve <target match or relation> from <search space>; optionally start with Given <context> when the query alone is ambiguous.',
  composeFrom: [
    'The desired relation between the query and relevant passages, such as answering the question, semantic similarity, or attribution.',
    'A short description of the search space, such as personal notes, personal chat history, messages and notes, or a named source.',
    'Optional hidden context for the query if you have any.',
  ],
  rules: [
    'Write one concise retrieval-focused sentence.',
    'A simple instruction is preferred when the query and filters already make the context clear.',
    'Add Given <context> only when the query depends on hidden conversational context or a special interpretation.',
    'Use filters for hard constraints such as source, person, collection, and time; use queryInstruction for semantic relevance.',
    'Do not include the literal Instruct: or Query: labels; Exomem adds the Harrier wrapper.',
    'Avoid answer-format instructions such as summarize or cite sources; those belong after retrieval.',
    'When an episodic framing (did I write down X after event Y) misses, re-query with the remembered content itself as the query text; content phrasing reliably outranks episode descriptions.',
  ],
  examples: [
    {
      label: 'answer from notes',
      instruction:
        'Retrieve passages from personal notes that answer the question.',
    },
    {
      label: 'semantic similarity',
      instruction:
        'Given a phrase or idea from the current conversation, retrieve semantically similar passages from personal notes.',
    },
    {
      label: 'attribution in chat',
      instruction:
        'Given a user question about who said this, retrieve messages from personal chat history that identify the speaker and statement.',
    },
    {
      label: 'dated evidence',
      instruction:
        'Given this query representing a prediction, retrieve passages from messages and notes where the prediction was made.',
    },
    {
      label: 'episodic recall retry',
      instruction:
        'Given remembered wording from a note the user recalls writing, retrieve passages from personal notes containing that content.',
    },
  ],
};
