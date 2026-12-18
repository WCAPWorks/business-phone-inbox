/** One in-flight refresh and one trailing invalidation. Bursts in the same
 * event turn share a request; an event during a request is never lost. */
export function createRefreshQueue(task: (signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController();
  let running: Promise<void> | null = null;
  let dirty = false;
  return {
    signal: controller.signal,
    dispose() { controller.abort(); dirty = false; },
    run(): Promise<void> {
      if (controller.signal.aborted) return Promise.resolve();
      if (running) { dirty = true; return running; }
      running = Promise.resolve().then(async () => {
        do {
          dirty = false;
          if (!controller.signal.aborted) await task(controller.signal);
        } while (dirty && !controller.signal.aborted);
      }).finally(() => { running = null; });
      return running;
    },
  };
}
