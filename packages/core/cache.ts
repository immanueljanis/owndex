const MAX_KEYS = 5000;

const store = new Map<string, { expiresAt: number; value: Promise<unknown> }>();

/**
 * Returns the stored value for `key` while it is fresh, else calls `load`.
 * `ttl` is a number of milliseconds, or a function that picks the milliseconds from the loaded value.
 * With a function, the time starts when the load ends, and callers that arrive during the load share its promise.
 * A rejected load is removed, so the next call retries.
 * Before a load adds a key to a store of more than 5000 keys, every entry whose time has ended is deleted.
 * An entry that is still loading under a function ttl has no end time yet and is never deleted.
 * Live entries are never deleted, so keys of live entries should still come from a bounded set.
 */
export function cached<T>(key: string, ttl: number | ((value: T) => number), load: () => Promise<T>): Promise<T> {
  const hit = store.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value as Promise<T>;
  if (store.size > MAX_KEYS) pruneExpired();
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

function pruneExpired(): void {
  const now = Date.now();
  for (const [key, entry] of store) {
    if (entry.expiresAt <= now) store.delete(key);
  }
}

export function cacheSize(): number {
  return store.size;
}

export function clearCache(): void {
  store.clear();
}
