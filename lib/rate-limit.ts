import { isIPv6 } from "node:net";
import { dayCounts, resetDayCounts, utcDay } from "./counts.ts";
import { optionalEnv } from "./env.ts";
import { AppError } from "./http.ts";
import { DAY_MS } from "./parse.ts";

const MAX_KEYS = 10000;

const windows = new Map<string, { end: number; count: number }>();

/**
 * Fixed-window counter per key, kept in process memory.
 * Returns true when the call is allowed, false when `limit` is used up.
 * Before a new key is added to a map of more than 10000 keys, every entry
 * whose window has ended is deleted, so spoofed keys cannot grow the map for ever.
 */
export function rateLimit(key: string, limit: number, windowMs: number, now: number): boolean {
  const entry = windows.get(key);
  if (!entry || now >= entry.end) {
    if (!entry && windows.size > MAX_KEYS) pruneExpired(now);
    windows.set(key, { end: now + windowMs, count: 1 });
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count++;
  return true;
}

function pruneExpired(now: number): void {
  for (const [key, entry] of windows) {
    if (now >= entry.end) windows.delete(key);
  }
}

export function rateLimitSize(): number {
  return windows.size;
}

/**
 * Test hook: clears every per-key window and the memory day counts, which hold the daily budgets outside production.
 */
export function clearRateLimits(): void {
  windows.clear();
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
 * Then it applies the per-address limit: `limit` calls per `windowMs` (default 120 per 60 seconds) for each route name and client address.
 * The counter key is always `route:key`, where the key comes from `ipKey`: the address for IPv4 and the /64 prefix for IPv6.
 * Throws RATE_LIMITED, which a route maps to a 429 body through `toResponse`.
 */
export function enforceRateLimit(req: Request, route: string, limit = 120, windowMs = 60000): void {
  enforceSameSite(req);
  if (!rateLimit(`${route}:${ipKey(clientIp(req))}`, limit, windowMs, Date.now())) throw new AppError("RATE_LIMITED", "Too many requests");
}

/**
 * The shared limit of every route that can reach CoinGecko or Jupiter: 30 calls per minute (`upstream`), then 1000 calls per UTC day (`upstream-day`),
 * for each client key. The minute limit goes first, so a call that it refuses spends no unit of the day limit.
 * Without the day limit, one address that keeps to 30 calls per minute could use the whole daily CoinGecko budget in a few hours.
 * Call it after the own minute limit of the route and before the own day limit of the route.
 */
export function enforceUpstreamLimit(req: Request): void {
  enforceRateLimit(req, "upstream", 30);
  enforceRateLimit(req, "upstream-day", 1000, DAY_MS);
}

/**
 * Caps the total calls of all clients to one paid upstream: `cap` calls per `windowMs` for the whole process.
 * A window of one day (`DAY_MS`) counts in the day counts (`dayCounts`: PostgreSQL in production, so a restart keeps
 * the count) under the key `budget:<name>`, and resets at UTC midnight. Any other window counts in process memory and
 * is aligned to the Unix epoch, so one of 60000 ms resets at the start of each minute.
 * Throws BUSY, which a route maps to a 503 body through `toResponse`. Day counts that fail also throw BUSY, so a paid
 * call never goes ahead without its budget unit. Without `DATABASE_URL` in production, a day budget throws
 * CONFIG_MISSING.
 */
export async function enforceBudget(name: string, cap: number, windowMs: number): Promise<void> {
  if (windowMs === DAY_MS) return enforceDayBudgets([[name, cap]]);
  const now = Date.now();
  if (!rateLimit(`budget:${name}:${Math.floor(now / windowMs)}`, cap, windowMs, now)) {
    throw new AppError("BUSY", "Service is busy, try again later");
  }
}

/**
 * Spends one unit of each daily budget in one step, all or nothing, in the day counts under `budget:<name>`. A
 * budget that is used up spends no unit of the others. Throws BUSY when one is used up or the day counts fail, and
 * CONFIG_MISSING without `DATABASE_URL` in production.
 */
export async function enforceDayBudgets(budgets: [name: string, cap: number][]): Promise<void> {
  const limits = budgets.map(([name, cap]): [string, number] => [`budget:${name}`, cap]);
  if (!(await dayCounts().take(utcDay(Date.now()), limits))) throw new AppError("BUSY", "Service is busy, try again later");
}
