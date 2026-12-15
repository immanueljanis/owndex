import { database, failureCode, schemaOnce, type Db, type Sql } from "./db.ts";
import { AppError } from "./http.ts";
import { DAY_MS } from "./parse.ts";

/**
 * Counters per UTC day, for the caps and budgets that must survive a restart. `day` is a UTC date as `YYYY-MM-DD`
 * (`utcDay`). A limit below 1 refuses the take, and a limit above `MAX_LIMIT` counts as `MAX_LIMIT`.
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
 * The memory store also tells how many keys it holds and can drop them all, for the tests.
 */
export type MemoryDayCounts = DayCounts & { size(): number; clear(): void };

const TAKE =
  "INSERT INTO daily_counts (day, key, count) VALUES ($1, $2, 1) ON CONFLICT (day, key) DO UPDATE SET count = daily_counts.count + 1 WHERE daily_counts.count < $3 RETURNING count";
const GIVE_BACK = "UPDATE daily_counts SET count = count - 1 WHERE day = $1 AND key = $2 AND count > 0 RETURNING count";
const DROP_ZERO = "DELETE FROM daily_counts WHERE day = $1 AND key = $2 AND count = 0";
const ADD = "INSERT INTO daily_counts (day, key, count) VALUES ($1, $2, 1) ON CONFLICT (day, key) DO UPDATE SET count = daily_counts.count + 1";
const CLEANUP = "DELETE FROM daily_counts WHERE day < $1";
const CLEANUP_INTERVAL_MS = 3600000;
const KEEP_DAYS = 2;
const FULL = Symbol("limit reached");

/**
 * The largest limit the `integer` column can compare. An "effectively no cap" setting such as 10000000000 counts as this.
 */
export const MAX_LIMIT = 2147483647;

/**
 * The UTC date of a time in ms, as `YYYY-MM-DD`.
 */
export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * Writes one log line with the prefix `counts:`. It names the step and the error code only (a SQLSTATE, a Node code
 * such as ECONNREFUSED, or the error name), never the error message, which can hold the database host.
 */
function logFailure(step: string, err: unknown): void {
  console.error(`counts: ${step} failed (${failureCode(err)})`);
}

/**
 * The limits in sorted key order with each limit at most `MAX_LIMIT`, or null when a limit is below 1.
 */
function checkedLimits(limits: [string, number][]): [string, number][] | null {
  if (limits.some(([, limit]) => !(limit >= 1))) return null;
  return [...limits]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, limit]): [string, number] => [key, Math.min(limit, MAX_LIMIT)]);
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
      const checked = checkedLimits(limits);
      if (!checked) return false;
      for (const stored of counts.keys()) if (!stored.startsWith(`${day} `)) counts.delete(stored);
      if (checked.some(([key, limit]) => (counts.get(id(day, key)) ?? 0) >= limit)) return false;
      for (const [key] of checked) counts.set(id(day, key), (counts.get(id(day, key)) ?? 0) + 1);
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
    clear: () => counts.clear(),
  };
}

/**
 * The steps of `take`, `giveBack` and `add` inside a transaction of the caller, for a state change that must commit
 * together with its counts (a swap order and its cap slots). Each runs in sorted key order, like the store.
 * `takeIn` takes all keys or none: when a key is full, it gives back the keys it took in this call and returns false,
 * and the caller's transaction goes on. A database error rejects, and the caller's transaction rolls back.
 */
export async function takeIn(tx: Sql, day: string, limits: [key: string, limit: number][]): Promise<boolean> {
  const checked = checkedLimits(limits);
  if (!checked) return false;
  const taken: string[] = [];
  for (const [key, limit] of checked) {
    if ((await tx.query(TAKE, [day, key, limit])).rows.length === 0) {
      await giveBackIn(tx, day, taken);
      return false;
    }
    taken.push(key);
  }
  return true;
}

/**
 * Subtracts 1 from each key inside the caller's transaction, never below 0, and deletes a row that reaches 0.
 */
export async function giveBackIn(tx: Sql, day: string, keys: string[]): Promise<void> {
  for (const key of [...keys].sort()) {
    const left = (await tx.query(GIVE_BACK, [day, key])).rows as { count?: number }[];
    if (left[0]?.count === 0) await tx.query(DROP_ZERO, [day, key]);
  }
}

/**
 * Adds 1 to each key inside the caller's transaction, without a limit.
 */
export async function addIn(tx: Sql, day: string, keys: string[]): Promise<void> {
  for (const key of [...keys].sort()) await tx.query(ADD, [day, key]);
}

/**
 * The PostgreSQL store, in the table `daily_counts` of the schema steps (`SCHEMA_STEPS` in packages/core/db.ts), which the first
 * call applies (`schemaOnce`: failed steps run again on the next call).
 * `take` of one key is that one statement, atomic on its own. `take` of more keys runs one transaction: for each key
 * in sorted order, one `INSERT ... ON CONFLICT DO UPDATE ... WHERE count < limit RETURNING count`. The row lock of each key holds until the end of the transaction, so parallel takes of one
 * key wait for each other and never pass its limit together. A key that returns no row is full: the transaction rolls
 * back, so no key changes, and `take` returns false. Any other failure logs one line and throws BUSY.
 * `giveBack` and `add` each run one transaction over the keys in sorted order. A give back that reaches 0 deletes
 * the row in the same transaction, so refused orders leave no rows behind.
 * Rows of days more than 2 days before the take day are deleted from the take path, at most once per hour by the wall
 * clock, without waiting; a failed delete logs one line.
 */
export function pgDayCounts(db: Db): DayCounts {
  const ready = schemaOnce(db);
  let cleanedAt = Number.NEGATIVE_INFINITY;
  const cleanup = (day: string) => {
    const now = Date.now();
    if (now >= cleanedAt && now - cleanedAt < CLEANUP_INTERVAL_MS) return;
    cleanedAt = now;
    db.query(CLEANUP, [utcDay(Date.parse(day) - KEEP_DAYS * DAY_MS)]).catch((err: unknown) => logFailure("cleanup", err));
  };
  const each = (step: string, run: (tx: Sql) => Promise<void>) =>
    ready()
      .then(() => db.transaction(run))
      .catch((err: unknown) => logFailure(step, err));
  return {
    async take(day, limits) {
      const checked = checkedLimits(limits);
      if (!checked) return false;
      try {
        await ready();
        cleanup(day);
        if (checked.length === 1) return (await db.query(TAKE, [day, checked[0][0], checked[0][1]])).rows.length > 0;
        return await db.transaction(async (tx) => {
          for (const [key, limit] of checked) {
            if ((await tx.query(TAKE, [day, key, limit])).rows.length === 0) throw FULL;
          }
          return true;
        });
      } catch (err) {
        if (err === FULL) return false;
        logFailure("take", err);
        throw new AppError("BUSY", "Service is busy, try again later");
      }
    },
    giveBack: (day, keys) => each("give back", (tx) => giveBackIn(tx, day, keys)),
    add: (day, keys) => each("add", (tx) => addIn(tx, day, keys)),
  };
}

const memory = memoryDayCounts();
let shared: DayCounts | undefined;

/**
 * The day counts of this process: the PostgreSQL store on the process database (`database()`), made at the first
 * call, or one store in process memory when there is no database outside production. Without `DATABASE_URL` in
 * production: CONFIG_MISSING.
 */
export function dayCounts(): DayCounts {
  const db = database();
  if (!db) return memory;
  shared ??= pgDayCounts(db);
  return shared;
}

/**
 * Test hook: empties the memory store of `dayCounts`.
 */
export function resetDayCounts(): void {
  memory.clear();
}
