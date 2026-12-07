export { createKeyedDebounce };

/**
 * Debounce per key: repeated calls for one key collapse into a single run once
 * that key has been quiet for `delayMs`, without swallowing calls for others.
 */
function createKeyedDebounce<K>(
  run: (key: K) => unknown,
  delayMs: number,
  onError: (e: unknown) => void = () => {},
) {
  const timers = new Map<K, ReturnType<typeof setTimeout>>();
  return {
    schedule(key: K) {
      clearTimeout(timers.get(key));
      timers.set(
        key,
        setTimeout(async () => {
          timers.delete(key);
          try {
            await run(key);
          } catch (e) {
            onError(e);
          }
        }, delayMs),
      );
    },
    cancelAll() {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    },
  };
}
