import { optionalEnv } from "./env.ts";
import { AppError } from "./http.ts";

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

export function clearRateLimits(): void {
  windows.clear();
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
 * True for a request that a browser sent from another site.
 * `sec-fetch-site: cross-site` is set by the browser and a page cannot change it.
 * When `APP_ORIGIN` is set, an `Origin` header that differs from it also counts, including the value "null".
 * A request with neither header (curl, a server script) is not cross-site here and goes on to the address limit.
 */
function isCrossSite(req: Request): boolean {
  if (req.headers.get("sec-fetch-site") === "cross-site") return true;
  const allowed = optionalEnv("APP_ORIGIN")?.replace(/\/+$/, "");
  const origin = req.headers.get("origin");
  return allowed !== undefined && origin !== null && origin !== allowed;
}

/**
 * Guards a public route. A cross-site browser request throws FORBIDDEN before it can spend any address limit.
 * Then it applies the per-address limit: `limit` calls per 60 seconds (default 120) for each route name and client address.
 * Throws RATE_LIMITED, which a route maps to a 429 body through `toResponse`.
 */
export function enforceRateLimit(req: Request, route: string, limit = 120): void {
  if (isCrossSite(req)) throw new AppError("FORBIDDEN", "Cross-site request refused");
  if (!rateLimit(`${route}:${clientIp(req)}`, limit, 60000, Date.now())) throw new AppError("RATE_LIMITED", "Too many requests");
}

/**
 * Caps the total calls of all clients to one paid upstream: `cap` calls per `windowMs` for the whole process.
 * Throws BUSY, which a route maps to a 503 body through `toResponse`.
 */
export function enforceBudget(name: string, cap: number, windowMs: number): void {
  if (!rateLimit(`budget:${name}`, cap, windowMs, Date.now())) throw new AppError("BUSY", "Service is busy, try again later");
}
