import pg from "pg";
import { optionalEnv, requireEnv } from "./env.ts";
import { AppError } from "./http.ts";
import { DAY_MS } from "./parse.ts";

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
 * The memory store also tells how many keys it holds and can drop them all, for the tests.
 */
export type MemoryDayCounts = DayCounts & { size(): number; clear(): void };

/**
 * The one query call that the PostgreSQL store needs. A `pg.Pool`, a `pg.PoolClient` and a PGlite transaction all
 * have it.
 */
export type Sql = { query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }> };

/**
 * A database for the PostgreSQL store: plain queries, and `transaction`, which commits when `run` resolves and rolls
 * back and rethrows when it rejects. `poolDb` wraps a `pg.Pool`. A PGlite instance has this shape as it is.
 */
export type Db = Sql & { transaction<T>(run: (tx: Sql) => Promise<T>): Promise<T> };

const SCHEMA =
  "CREATE TABLE IF NOT EXISTS daily_counts (day date NOT NULL, key text NOT NULL, count integer NOT NULL CHECK (count >= 0), PRIMARY KEY (day, key))";
const TAKE =
  "INSERT INTO daily_counts (day, key, count) VALUES ($1, $2, 1) ON CONFLICT (day, key) DO UPDATE SET count = daily_counts.count + 1 WHERE daily_counts.count < $3 RETURNING count";
const GIVE_BACK = "UPDATE daily_counts SET count = count - 1 WHERE day = $1 AND key = $2 AND count > 0";
const ADD = "INSERT INTO daily_counts (day, key, count) VALUES ($1, $2, 1) ON CONFLICT (day, key) DO UPDATE SET count = daily_counts.count + 1";
const CLEANUP = "DELETE FROM daily_counts WHERE day < $1";
const CLEANUP_INTERVAL_MS = 3600000;
const KEEP_DAYS = 2;
const FULL = Symbol("limit reached");

export function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * Writes one log line with the prefix `counts:`. It names the step and the error code only (a SQLSTATE, a Node code
 * such as ECONNREFUSED, or the error name), never the error message, which can hold the database host.
 */
function logFailure(step: string, err: unknown): void {
  const code = err instanceof Error ? ((err as { code?: unknown }).code ?? err.name) : typeof err;
  console.error(`counts: ${step} failed (${String(code)})`);
}

function sortedLimits(limits: [string, number][]): [string, number][] {
  return [...limits].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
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
    clear: () => counts.clear(),
  };
}

/**
 * The PostgreSQL store, in the table `daily_counts`, which the first call creates when it does not exist (a failed
 * create runs again on the next call).
 * `take` runs one transaction: for each key in sorted order, one `INSERT ... ON CONFLICT DO UPDATE ... WHERE count <
 * limit RETURNING count`. The row lock of each key holds until the end of the transaction, so parallel takes of one
 * key wait for each other and never pass its limit together. A key that returns no row is full: the transaction rolls
 * back, so no key changes, and `take` returns false. Any other failure logs one line and throws BUSY.
 * `giveBack` and `add` each run one transaction, one statement per key in sorted order.
 * Rows of days more than 2 days before the take day are deleted from the take path, at most once per hour by the wall
 * clock, without waiting; a failed delete logs one line.
 */
export function pgDayCounts(db: Db): DayCounts {
  let schema: Promise<unknown> | undefined;
  let cleanedAt = Number.NEGATIVE_INFINITY;
  const ready = () =>
    (schema ??= db.query(SCHEMA).catch((err: unknown) => {
      schema = undefined;
      throw err;
    }));
  const cleanup = (day: string) => {
    const now = Date.now();
    if (now >= cleanedAt && now - cleanedAt < CLEANUP_INTERVAL_MS) return;
    cleanedAt = now;
    db.query(CLEANUP, [utcDay(Date.parse(day) - KEEP_DAYS * DAY_MS)]).catch((err: unknown) => logFailure("cleanup", err));
  };
  const each = (step: string, text: string, day: string, keys: string[]) =>
    ready()
      .then(() =>
        db.transaction(async (tx) => {
          for (const key of [...keys].sort()) await tx.query(text, [day, key]);
        }),
      )
      .catch((err: unknown) => logFailure(step, err));
  return {
    async take(day, limits) {
      try {
        await ready();
        cleanup(day);
        return await db.transaction(async (tx) => {
          for (const [key, limit] of sortedLimits(limits)) {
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
    giveBack: (day, keys) => each("give back", GIVE_BACK, day, keys),
    add: (day, keys) => each("add", ADD, day, keys),
  };
}

/**
 * Wraps a `pg.Pool` as a `Db`. A transaction takes one client: BEGIN, `run`, COMMIT; on any error ROLLBACK and
 * rethrow. A client whose ROLLBACK fails is destroyed, not put back in the pool.
 */
export function poolDb(pool: pg.Pool): Db {
  return {
    query: (text, params) => pool.query(text, params),
    async transaction(run) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query("BEGIN");
        const result = await run(client);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK").catch((rollbackErr: Error) => {
          broken = rollbackErr;
        });
        throw err;
      } finally {
        client.release(broken);
      }
    },
  };
}

const memory = memoryDayCounts();
let shared: DayCounts | undefined;

/**
 * The day counts of this process. With `DATABASE_URL` set: the PostgreSQL store on one module-level `pg.Pool` (5
 * connections at most, 5 s to connect, 30 s idle, `statement_timeout` 5 s per connection), made at the first call.
 * Without it in production (`NODE_ENV=production`): CONFIG_MISSING. Without it elsewhere: one store in process memory,
 * so `npm run dev` and the tests need no database.
 * An error of an idle pool connection logs one line and does not stop the process.
 */
export function dayCounts(): DayCounts {
  if (!optionalEnv("DATABASE_URL") && optionalEnv("NODE_ENV") !== "production") return memory;
  if (shared) return shared;
  const pool = new pg.Pool({
    connectionString: requireEnv("DATABASE_URL"),
    max: 5,
    connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30000,
    statement_timeout: 5000,
  });
  pool.on("error", (err) => logFailure("idle connection", err));
  shared = pgDayCounts(poolDb(pool));
  return shared;
}

/**
 * Test hook: empties the memory store of `dayCounts`.
 */
export function resetDayCounts(): void {
  memory.clear();
}
