/**
 * Counters per UTC day, for the caps and budgets that must survive a restart. `day` is a UTC date as `YYYY-MM-DD`
 * (`utcDay`). Every limit is a positive whole number.
 * - `take` adds 1 to every key only when every key is below its limit, all or nothing, and returns whether it took. A
 *   store that fails throws BUSY (503), so a caller never goes ahead without its counts.
 * - `giveBack` subtracts 1 from each key, never below 0.
 * - `add` adds 1 to each key without a limit.
 * `giveBack` and `add` never reject: a failure logs one line, and the call that asked goes on.
 * Lock order: `take`, `giveBack` and `add` touch their keys in sorted key order (UTF-16 code units, the order of
 * `Array.prototype.sort`), so two callers never wait for each other in a cycle.
 */
export type DayCounts = {
  take(day: string, limits: [key: string, limit: number][]): Promise<boolean>;
  giveBack(day: string, keys: string[]): Promise<void>;
  add(day: string, keys: string[]): Promise<void>;
};

/**
 * The memory store also tells how many keys it holds, for the tests.
 */
export type MemoryDayCounts = DayCounts & { size(): number };

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * The store of `npm run dev` and the tests: one map in process memory, lost on a restart. A take of one day first
 * drops the keys of every other day, so the map holds about one day. A count that reaches 0 deletes its key.
 */
export function memoryDayCounts(): MemoryDayCounts {
  const counts = new Map<string, number>();
  const id = (day: string, key: string) => `${day} ${key}`;
  return {
    async take(day, limits) {
      for (const stored of counts.keys()) if (!stored.startsWith(`${day} `)) counts.delete(stored);
      if (limits.some(([key, limit]) => (counts.get(id(day, key)) ?? 0) >= limit)) return false;
      for (const [key] of limits) counts.set(id(day, key), (counts.get(id(day, key)) ?? 0) + 1);
      return true;
    },
    async giveBack(day, keys) {
      for (const key of keys) {
        const count = counts.get(id(day, key)) ?? 0;
        if (count > 1) counts.set(id(day, key), count - 1);
        else counts.delete(id(day, key));
      }
    },
    async add(day, keys) {
      for (const key of keys) counts.set(id(day, key), (counts.get(id(day, key)) ?? 0) + 1);
    },
    size: () => counts.size,
  };
}
