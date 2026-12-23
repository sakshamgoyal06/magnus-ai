// No React Native imports, so it runs under `node --test`.

/** Changes announced together ("items" and "today" after one tap) count as one. */
const TOGETHER_MS = 50;

/**
 * One request at a time per key. Several blocks on a screen (and hidden tabs) show the same thing; they
 * used to ask the server for it once each. `changed` means the data was just changed: a request already on
 * its way may have missed that, so one more follows it, shared by everyone who asked.
 */
export function sharedLoads(clock: () => number = Date.now) {
  const running = new Map<string, { at: number; answer: Promise<unknown>; next: Promise<unknown> | null }>();
  function start(key: string, fetcher: () => Promise<unknown>): Promise<unknown> {
    const answer = fetcher().finally(() => { if (running.get(key) === mine) running.delete(key); });
    const mine = { at: clock(), answer, next: null };
    running.set(key, mine);
    return answer;
  }
  return function load<T>(key: string, fetcher: () => Promise<T>, changed: boolean): Promise<T> {
    const now = running.get(key);
    if (!now) return start(key, fetcher) as Promise<T>;
    if (!changed || clock() - now.at < TOGETHER_MS) return now.answer as Promise<T>;
    now.next ??= now.answer.catch(() => {}).then(() => load(key, fetcher, false));
    return now.next as Promise<T>;
  };
}
