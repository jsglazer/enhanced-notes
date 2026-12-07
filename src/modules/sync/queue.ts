export { createSyncQueue };

export interface SyncOptions {
  quiet: boolean;
  skipActive: boolean;
  reason: string;
  background: boolean;
}

interface Request<T> {
  /** undefined = every synced note. */
  items: T[] | undefined;
  options: SyncOptions;
  promise: Promise<void>;
}

/**
 * Runs sync passes one at a time without losing requests.
 *
 * A request that arrives during a pass waits for it. Waiting requests with the
 * same behaviour are merged into one pass, so a burst of note edits costs one
 * rerun. Requests that behave differently stay separate: merging a background
 * pass into a manual one could pop a conflict dialog over another app.
 *
 * {@link exclusive} lets other code that moves synced files take the same turn.
 */
function createSyncQueue<T>(
  run: (items: T[] | undefined, options: SyncOptions) => Promise<void>,
) {
  let tail: Promise<unknown> = Promise.resolve();
  let active = 0;
  const waiting = new Map<string, Request<T>>();

  function exclusive<R>(task: () => Promise<R>): Promise<R> {
    active += 1;
    const result = tail.then(task).finally(() => {
      active -= 1;
    });
    tail = result.catch(() => {});
    return result;
  }

  function request(
    items: T[] | undefined,
    options: SyncOptions,
  ): Promise<void> {
    const key = [options.quiet, options.skipActive, options.background].join();
    const queued = waiting.get(key);
    if (queued) {
      queued.items =
        queued.items && items
          ? Array.from(new Set([...queued.items, ...items]))
          : undefined;
      return queued.promise;
    }
    const entry = { items, options } as Request<T>;
    waiting.set(key, entry);
    entry.promise = exclusive(async () => {
      // From here on, new requests need a fresh pass: this one may already
      // have looked at the note they are about.
      waiting.delete(key);
      await run(entry.items, entry.options);
    });
    return entry.promise;
  }

  return { request, exclusive, isBusy: () => active > 0 };
}
