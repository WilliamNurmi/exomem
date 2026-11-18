export class QueueFullError extends Error {
  public constructor(maxQueued: number) {
    super(`More than ${String(maxQueued)} requests are already waiting.`);
    this.name = 'QueueFullError';
  }
}

export interface ConcurrencyLimiter {
  readonly run: <T>(task: () => Promise<T>) => Promise<T>;
  readonly activeCount: () => number;
  readonly queuedCount: () => number;
}

export const createConcurrencyLimiter = (maxConcurrent: number, maxQueued: number): ConcurrencyLimiter => {
  // mutating: a limiter is a small state machine (running count + FIFO of waiters).
  const mutatingState = { active: 0 };
  const mutatingWaiters: (() => void)[] = [];

  const release = (): void => {
    mutatingState.active -= 1;
    mutatingWaiters.shift()?.();
  };

  const acquire = async (): Promise<void> => {
    if (mutatingState.active < maxConcurrent) {
      mutatingState.active += 1;
      return;
    }

    if (mutatingWaiters.length >= maxQueued) {
      throw new QueueFullError(maxQueued);
    }

    await new Promise<void>((resolveWaiter) => {
      mutatingWaiters.push(() => {
        mutatingState.active += 1;
        resolveWaiter();
      });
    });
  };

  return {
    run: async (task) => {
      await acquire();

      try {
        return await task();
      } finally {
        release();
      }
    },
    activeCount: () => mutatingState.active,
    queuedCount: () => mutatingWaiters.length,
  };
};
