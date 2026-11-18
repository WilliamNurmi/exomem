import { QueryChannel } from '../query';
import { DOGFOODING_LOG_PATH, DOGFOODING_NOTE, REMOTE_FEEDBACK_NOTE } from '../query/dogfooding';

// Client caveats observed in Claude Desktop and Codex (2026-03-02):
// - initialize.instructions is not surfaced in default tool context
// - Claude Desktop tool list truncates descriptions to ~79 chars
// Keep critical service context in the first ~79 chars of about/capabilities descriptions and payload.
// Directory scanners cache these instructions, so the relay variant must read the
// same for the demo workspace and for every user's device.
const SHARED_INSTRUCTIONS = [
  'Exomem is the user\'s personal-memory retrieval service over normalized record graph of messages and notes.',
  'Use it to search and explore conversations and notes by exact keywords or semantic query, optionally constrained to time or people.',
  'Use filters for hard source/time/person constraints; use queryInstruction for semantic relation and corpus description.',
  'Typical workflow: when your task could benefit from the user\'s personal records, call capabilities first to discover what\'s available, then search or list_records, open hits with get, and broaden context with expand.',
  'Images and audio attached to a record appear under related.assets when get is called with include.assets; read their exomem://asset/{id} URIs as resources (?variant=thumbnail for a small JPEG, original up to 3 MB).',
];

// What a relay connection hides (local-only sources) and that an account may
// be on the demo workspace are stated by capabilities and by every demo
// result, so the instructions read the same whatever the device's policy.
const RELAY_INSTRUCTIONS = [
  'This connection reaches the Exomem the user runs on their own machine via exomem.io.',
  REMOTE_FEEDBACK_NOTE,
];

export const buildServerInstructions = (input: {
  readonly channel: QueryChannel;
  readonly feedbackLogPath?: string;
}): string =>
  [
    ...SHARED_INSTRUCTIONS,
    ...(input.channel === 'relay'
      ? RELAY_INSTRUCTIONS
      : [`${DOGFOODING_NOTE} Log file: ${input.feedbackLogPath ?? DOGFOODING_LOG_PATH}`]),
  ].join(' ');
