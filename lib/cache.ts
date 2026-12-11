const store = new Map<string, { expiresAt: number; value: Promise<unknown> }>();

/**
 * Returns the stored value for `key` while it is fresh, else calls `load`.
 * `ttl` is a number of milliseconds, or a function that picks the milliseconds from the loaded value.
 * With a function, the time starts when the load ends, and callers that arrive during the load share its promise.
 * A rejected load is removed, so the next call retries.
 * The store has no size limit: keys must come from a bounded set.
 */
export function cached<T>(key: string, ttl: number | ((value: T) => number), load: () => Promise<T>): Promise<T> {
  const hit = store.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value as Promise<T>;
  const value = load();
  const entry = { expiresAt: typeof ttl === "number" ? Date.now() + ttl : Infinity, value: value as Promise<unknown> };
  store.set(key, entry);
  value.then(
    (loaded) => {
      if (typeof ttl === "function") entry.expiresAt = Date.now() + ttl(loaded);
    },
    () => {
      if (store.get(key) === entry) store.delete(key);
    },
  );
  return value;
}

export function clearCache(): void {
  store.clear();
}
