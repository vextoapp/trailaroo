// How a download makes its requests: six at once, and none waited for without end.
const AT_ONCE = 6;
/** On weak signal a request can hang without failing. Long enough for the largest piece at a few KB a second. */
const REQUEST_MS = 30_000;

/** Runs `fn` on every item, six at once. When one fails the rest aren't started; those under way finish first. */
export async function sixAtOnce<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  const queue = items.entries(); // shared, so each item is taken once
  let failed = false;
  const work = async () => {
    for (const [i, item] of queue) {
      if (failed) return;
      try {
        results[i] = await fn(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  for (const worker of await Promise.allSettled(Array.from({ length: AT_ONCE }, work))) if (worker.status === "rejected") throw worker.reason;
  return results;
}

/** Runs `fn` until it answers, `signal` fires or `ms` have gone by, whichever is first. Without a signal it just runs. */
export async function limited<T>(signal: AbortSignal | undefined, fn: (signal?: AbortSignal) => Promise<T>, ms = REQUEST_MS): Promise<T> {
  if (!signal) return fn();
  signal.throwIfAborted();
  // Not AbortSignal.any: Safari has it only since 17.4.
  const own = new AbortController();
  const stop = () => own.abort(signal.reason);
  const timer = setTimeout(() => own.abort(new DOMException("No answer in time", "TimeoutError")), ms);
  signal.addEventListener("abort", stop);
  try {
    const stopped = new Promise<never>((_, fail) => own.signal.addEventListener("abort", () => fail(own.signal.reason)));
    return await Promise.race([fn(own.signal), stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
