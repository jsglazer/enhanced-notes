export { createLazyServer };

interface Server {
  ready(): Promise<void>;
  terminate(): void;
}

/**
 * Own one lazily started worker.
 *
 * `get()` memoises the start-up PROMISE, not the finished server: callers that
 * arrive while the worker is still starting share it instead of each spawning
 * another one that nobody ever terminates. A failed start is cleared so the
 * next call retries.
 *
 * `close()` terminates the worker even while it is still starting, and is
 * final: a late `get()` during shutdown must not bring a worker back, because a
 * live worker keeps the plugin from being removed without a restart.
 */
function createLazyServer<T extends Server>(create: () => T) {
  let current: { server: T; promise: Promise<T> } | undefined;
  let closed = false;

  return {
    get(): Promise<T> {
      if (closed) {
        return Promise.reject(new Error("worker requested after shutdown"));
      }
      if (!current) {
        const server = create();
        const promise = server.ready().then(
          () => server,
          (e) => {
            if (current?.server === server) {
              current = undefined;
            }
            server.terminate();
            throw e;
          },
        );
        current = { server, promise };
      }
      return current.promise;
    },

    close(): void {
      closed = true;
      const server = current?.server;
      current = undefined;
      server?.terminate();
    },
  };
}
