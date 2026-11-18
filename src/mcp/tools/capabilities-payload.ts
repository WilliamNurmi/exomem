import { CapabilitiesResponse } from '../../query';

import { DEMO_NOTICE, ExomemMcpContext } from '../context';

// The feedback path is the file this server's log_feedback writes to; a relay
// caller never sees a local path, whichever services answered (the unscoped
// ones report the default log).
const describeFeedbackForContext = (
  feedback: CapabilitiesResponse['feedback'],
  context: ExomemMcpContext,
): CapabilitiesResponse['feedback'] => {
  const { dogfoodingLogPath: serviceLogPath, ...feedbackWithoutPath } = feedback;

  return context.channel === 'relay'
    ? feedbackWithoutPath
    : { ...feedbackWithoutPath, dogfoodingLogPath: context.feedbackLogPath ?? serviceLogPath };
};

// The access channel is the connection's, whichever services answered (the
// unscoped ones report `direct`); in the demo workspace the overview's first
// sentence states that the data is synthetic.
export const describeCapabilitiesForContext = (
  response: CapabilitiesResponse,
  context: ExomemMcpContext,
): CapabilitiesResponse => {
  const withChannel = {
    ...response,
    feedback: describeFeedbackForContext(response.feedback, context),
    access: { ...response.access, channel: context.channel },
  };

  return context.demo
    ? {
        ...withChannel,
        service: {
          ...withChannel.service,
          description: `${DEMO_NOTICE}. ${withChannel.service.description}`,
        },
      }
    : withChannel;
};
