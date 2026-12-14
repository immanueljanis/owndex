import { isIPv6 } from "node:net";
import { MAX_LIMIT, dayCounts, resetDayCounts, utcDay } from "./counts.ts";
import { database, failureCode, schemaOnce, type Db } from "./db.ts";
import { optionalEnv } from "./env.ts";
import { AppError } from "./http.ts";
import { DAY_MS } from "./parse.ts";

/**
 * Fixed windows of calls per key, for the per-address limits and the minute budgets. `take(key, limit, windowMs, now)`
 * counts one call at `now` (ms): a key with no window, or whose window ended (`now` at or past its end), opens a new
 * window from `now` to `now + windowMs` with a count of 1, and the call passes. Inside a window the call passes and
 * counts only while the count is below `limit`, so a refused call spends nothing. A limit above `MAX_LIMIT` counts as
 * `MAX_LIMIT`. A store that fails throws BUSY (503), so a budget never lets a call through without its count; a
 * per-address limit then counts in process memory (`enforceRateLimit`).
 */
export type RateWindows = { take(key: string, limit: number, windowMs: number, now: number): Promise<boolean> };

/**
 * The memory store also tells how many keys it holds and can drop them all, for the tests.
 */
export type MemoryRateWindows = RateWindows & { size(): number; clear(): void };

const MAX_KEYS = 10000;
const TAKE =
  "INSERT INTO rate_windows AS w (key, ends_at, count) VALUES ($1, $3, 1) ON CONFLICT (key) DO UPDATE SET " +
  "count = CASE WHEN w.ends_at <= $2 THEN 1 ELSE w.count + 1 END, ends_at = CASE WHEN w.ends_at <= $2 THEN EXCLUDED.ends_at ELSE w.ends_at END " +
  "WHERE w.ends_at <= $2 OR w.count < $4 RETURNING count";
const CLEANUP =
  "WITH ended AS (DELETE FROM rate_windows WHERE key IN (SELECT key FROM rate_windows WHERE ends_at <= $1 LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING 1) " +
  "SELECT count(*)::int AS deleted FROM ended";
const CLEANUP_INTERVAL_MS = 60000;
const CLEANUP_BATCH = 1000;

function busy(): AppError {
  return new AppError("BUSY", "Service is busy, try again later");
}

/**
 * The store of `npm run dev` and the tests: one map in process memory, lost on a restart. Before a new key is added to
 * a map of more than 10000 keys, every window that ended is deleted, so spoofed keys cannot grow the map for ever.
 */
export function memoryRateWindows(): MemoryRateWindows {
  const windows = new Map<string, { end: number; count: number }>();
  return {
    async take(key, limit, windowMs, now) {
      const entry = windows.get(key);
      if (!entry || now >= entry.end) {
        if (!entry && windows.size > MAX_KEYS) for (const [stored, { end }] of windows) if (now >= end) windows.delete(stored);
        windows.set(key, { end: now + windowMs, count: 1 });
        return true;
      }
      if (entry.count >= limit) return false;
      entry.count++;
      return true;
    },
    size: () => windows.size,
    clear: () => windows.clear(),
  };
}

/**
 * The PostgreSQL store, in the UNLOGGED table `rate_windows` of the schema steps (a database crash only resets the
 * open windows). A check is one statement, `INSERT ... ON CONFLICT DO UPDATE ... WHERE ... RETURNING count`, which
 * opens a new window, counts the call, or returns no row when the window is full. The row lock of the key holds for that
 * one statement, so parallel checks of one key, from one replica or many, wait for each other and never pass the limit
 * together. `now` comes from the clock of the replica that checks, so replicas share a window only as well as their
 * clocks agree. Windows that ended are deleted from the check path at most once per minute (by `now`), without
 * waiting, in batches of 1000 rows (`deleteEnded`); a failed delete logs one line. A failed check logs one line with
 * the error code and throws BUSY.
 */
export function pgRateWindows(db: Db): RateWindows {
  const ready = schemaOnce(db);
  let cleanedAt = Number.NEGATIVE_INFINITY;
  const cleanup = (now: number) => {
    if (now >= cleanedAt && now - cleanedAt < CLEANUP_INTERVAL_MS) return;
    cleanedAt = now;
    deleteEnded(db, now).catch((err: unknown) => console.error(`rate: cleanup failed (${failureCode(err)})`));
  };
  return {
    async take(key, limit, windowMs, now) {
      try {
        await ready();
        cleanup(now);
        return (await db.query(TAKE, [key, now, now + windowMs, Math.min(limit, MAX_LIMIT)])).rows.length > 0;
      } catch (err) {
        console.error(`rate: take failed (${failureCode(err)})`);
        throw busy();
      }
    },
  };
}

/**
 * Deletes the windows that ended at `now` in batches of `CLEANUP_BATCH` rows, one short statement each, until a
 * batch deletes fewer rows. A batch reads the index on `ends_at` and skips a row that a check holds, so it never waits
 * for a check and never holds many row locks.
 */
async function deleteEnded(db: Db, now: number): Promise<void> {
  let deleted = CLEANUP_BATCH;
  while (deleted === CLEANUP_BATCH) [{ deleted }] = (await db.query(CLEANUP, [now, CLEANUP_BATCH])).rows as { deleted: number }[];
}

const memory = memoryRateWindows();
let shared: RateWindows | undefined;

/**
 * The rate windows of this process: the PostgreSQL store on the process database (`database()`), made at the first
 * call, so every replica counts in the same windows, or one store in process memory when there is no database outside
 * production. Without `DATABASE_URL` in production: CONFIG_MISSING.
 */
export function rateWindows(): RateWindows {
  const db = database();
  if (!db) return memory;
  shared ??= pgRateWindows(db);
  return shared;
}

/**
 * Test hook: empties the memory rate windows and the memory day counts, which hold the daily budgets outside production.
 */
export function clearRateLimits(): void {
  memory.clear();
  resetDayCounts();
}

/**
 * Reads the client address that the reverse proxy appended to `x-forwarded-for`.
 * The app runs behind exactly one proxy, which adds the real peer address at the end.
 * Earlier entries come from the client and can be forged, so only the last entry is used.
 * Falls back to `x-real-ip`, then to "local".
 */
export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  return forwarded || req.headers.get("x-real-ip")?.trim() || "local";
}

/**
 * Turns a client address into the key that the limits count.
 * An IPv4 address, an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`, which gives the key of its IPv4 address) and any text that is not an address stay as they are.
 * An IPv6 address becomes its /64 prefix, written as `first:four:groups::/64` in lower case, because one subscriber often holds a whole /64
 * and can take any address in it, so a limit per full address would be no limit.
 * A zone suffix (`%eth0`) is dropped first.
 */
export function ipKey(ip: string): string {
  const bare = ip.split("%")[0];
  if (!isIPv6(bare)) return ip;
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(bare);
  const mapped = /^(?:0{0,4}:){2,5}ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare);
  if (mapped) return mapped[1];
  const words = tail ? tail[2].split(".").map(Number) : [];
  const text = tail ? `${tail[1]}${((words[0] << 8) | words[1]).toString(16)}:${((words[2] << 8) | words[3]).toString(16)}` : bare;
  const [head, rest] = text.split("::");
  const left = head ? head.split(":") : [];
  const right = rest ? rest.split(":") : [];
  const groups = rest === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right];
  return `${groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(":")}::/64`;
}

/**
 * Returns the origin (scheme, lower-case host, port) of a URL string, or undefined when it does not parse or has an opaque origin.
 */
function originOf(value: string): string | undefined {
  try {
    const origin = new URL(value).origin;
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

/**
 * True for a request that a browser sent from another site.
 * `sec-fetch-site: cross-site` is set by the browser and a page cannot change it.
 * When `APP_ORIGIN` is set and an `Origin` header exists, both are parsed and their origins must be equal.
 * An `Origin` that does not parse (for example "null") counts as another site, and so does every `Origin` when `APP_ORIGIN` itself does not parse.
 * A request with neither header (curl, a server script) is not cross-site here and goes on to the address limit.
 */
function isCrossSite(req: Request): boolean {
  if (req.headers.get("sec-fetch-site") === "cross-site") return true;
  const allowed = optionalEnv("APP_ORIGIN");
  const origin = req.headers.get("origin");
  if (allowed === undefined || origin === null) return false;
  const actual = originOf(origin);
  return actual === undefined || actual !== originOf(allowed);
}

/** Throws FORBIDDEN for a cross-site browser request. `enforceRateLimit` calls it first; a route without an upfront limit calls it alone. */
export function enforceSameSite(req: Request): void {
  if (isCrossSite(req)) throw new AppError("FORBIDDEN", "Cross-site request refused");
}

/**
 * Guards a public route. A cross-site browser request throws FORBIDDEN before it can spend any address limit.
 * Then it applies the per-address limit: `limit` calls per `windowMs` (default 120 per 60 seconds) for each route name and client address,
 * in a window that starts at the first call. The counter key is always `route:key`, where the key comes from `ipKey`: the address for IPv4
 * and the /64 prefix for IPv6. The count lives in `store` (`rateWindows()`: PostgreSQL in production, so all replicas share it).
 * When the store fails (BUSY, after its one log line), the call counts in the memory windows of this process instead, so
 * a database outage turns the limit into a per-replica limit and never stops a route. Only the per-address limits fall
 * back: the budgets and the caps stay fail-closed.
 * Throws RATE_LIMITED, which a route maps to a 429 body through `toResponse`.
 */
export async function enforceRateLimit(req: Request, route: string, limit = 120, windowMs = 60000, store = rateWindows()): Promise<void> {
  enforceSameSite(req);
  const key = `${route}:${ipKey(clientIp(req))}`;
  const now = Date.now();
  const passed = await store.take(key, limit, windowMs, now).catch((err: unknown) => {
    if (err instanceof AppError && err.code === "BUSY") return memory.take(key, limit, windowMs, now);
    throw err;
  });
  if (!passed) throw new AppError("RATE_LIMITED", "Too many requests");
}

/**
 * The shared limit of every route that can reach CoinGecko or Jupiter: 30 calls per minute (`upstream`), then 1000 calls per UTC day (`upstream-day`),
 * for each client key. The minute limit goes first, so a call that it refuses spends no unit of the day limit.
 * Without the day limit, one address that keeps to 30 calls per minute could use the whole daily CoinGecko budget in a few hours.
 * Call it after the own minute limit of the route and before the own day limit of the route.
 */
export async function enforceUpstreamLimit(req: Request, store = rateWindows()): Promise<void> {
  await enforceRateLimit(req, "upstream", 30, 60000, store);
  await enforceRateLimit(req, "upstream-day", 1000, DAY_MS, store);
}

/**
 * Caps the total calls of all clients to one paid upstream: `cap` calls per `windowMs` for all replicas together.
 * Every window counts in the database in production. A window of one day (`DAY_MS`) counts in the day counts
 * (`dayCounts`, a logged table, so a database crash keeps it) under the key `budget:<name>`, shared with
 * `enforceDayBudgets`, and resets at UTC midnight. Any other window counts in `store` (`rateWindows()`) under the key
 * `budget:<name>:<windowMs>:<window number>`, aligned to the Unix epoch, so one of 60000 ms resets at the start of each
 * minute, and two windows of one name never share a count.
 * Throws BUSY, which a route maps to a 503 body through `toResponse`. A store that fails also throws BUSY, so a paid
 * call never goes ahead without its budget unit. Without `DATABASE_URL` in production: CONFIG_MISSING.
 */
export async function enforceBudget(name: string, cap: number, windowMs: number, store = rateWindows()): Promise<void> {
  if (windowMs === DAY_MS) return enforceDayBudgets([[name, cap]]);
  const now = Date.now();
  if (!(await store.take(`budget:${name}:${windowMs}:${Math.floor(now / windowMs)}`, cap, windowMs, now))) throw busy();
}

/**
 * Spends one unit of each daily budget in one step, all or nothing, in the day counts under `budget:<name>`. A
 * budget that is used up spends no unit of the others. Throws BUSY when one is used up or the day counts fail, and
 * CONFIG_MISSING without `DATABASE_URL` in production.
 */
export async function enforceDayBudgets(budgets: [name: string, cap: number][]): Promise<void> {
  const limits = budgets.map(([name, cap]): [string, number] => [`budget:${name}`, cap]);
  if (!(await dayCounts().take(utcDay(Date.now()), limits))) throw busy();
}
