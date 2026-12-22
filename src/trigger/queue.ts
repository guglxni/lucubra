/**
 * Serial trigger queue: one run at a time, with at most one run queued while
 * the current one is in flight. Triggers that arrive after the queue is full
 * only wait for the run already queued. A run that fails does not drop the
 * queued one: the queue drains first, then the first error reaches the caller.
 */
export function createSerialQueue<Args extends unknown[]>(
  run: (...args: Args) => Promise<unknown>,
): (...args: Args) => Promise<void> {
  let running = false;
  let queued: { args: Args } | null = null;

  return async (...args: Args): Promise<void> => {
    if (running) {
      if (queued === null) queued = { args };
      return;
    }
    running = true;
    const errors: unknown[] = [];
    try {
      let next: { args: Args } | null = { args };
      while (next !== null) {
        queued = null;
        try { await run(...next.args); } catch (e) { errors.push(e); }
        next = queued;
      }
    } finally {
      running = false;
    }
    if (errors.length > 0) throw errors[0];
  };
}
