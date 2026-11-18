import { McpServer } from '@modelcontextprotocol/server';

import { appendDogfoodingEntry } from '../../query/dogfooding';

import { ExomemMcpContext } from '../context';
import { logFeedbackInputSchema } from '../schemas';

import { registerExomemTool } from './register-tool';

export const registerLogFeedbackTool = (
  server: McpServer,
  context: ExomemMcpContext,
  options: {
    readonly logPath?: string;
    readonly now?: () => Date;
  } = {},
): void => {
  registerExomemTool(server, context, {
    name: 'log_feedback',
    description:
      'Record one line of feedback about the Exomem service itself (bug, friction, gap, idea or win). Through exomem.io the note is kept by Gevolut Oy to improve Exomem; a direct connection writes it to the local feedback log. Redact the note or include only limited details the user has agreed to share.',
    inputSchema: logFeedbackInputSchema,
    run: (input) => {
      const entry = appendDogfoodingEntry(
        {
          date: (options.now ?? (() => new Date()))(),
          kind: input.kind,
          area: input.area,
          finding: input.finding,
          context: `via log_feedback, ${context.channel}${context.demo ? ', demo' : ''}`,
        },
        options.logPath,
      );

      return Promise.resolve({
        payload: {
          recorded: true,
          entry,
        },
        text: `Recorded: ${entry}`,
      });
    },
  });
};
