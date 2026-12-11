const store = new Map<string, { expiresAt: number; value: Promise<unknown> }>();

/**
 * Returns the stored value for `key` while it is fresh, else calls `load`.
 * Callers that arrive during a load share its promise.
 * A rejected load is removed, so the next call retries.
 * The store has no size limit: keys must come from a bounded set.
 */
export function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = store.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value as Promise<T>;
  const value = load();
  const entry = { expiresAt: Date.now() + ttlMs, value };
  store.set(key, entry);
  value.catch(() => {
    if (store.get(key) === entry) store.delete(key);
  });
  return value;
}

export function clearCache(): void {
  store.clear();
}
