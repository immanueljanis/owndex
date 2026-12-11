const windows = new Map<string, { start: number; count: number }>();

/**
 * Fixed-window counter per key, kept in process memory.
 * Returns true when the call is allowed, false when `limit` is used up.
 * The map has no size limit: keys must come from a bounded set.
 */
export function rateLimit(key: string, limit: number, windowMs: number, now: number): boolean {
  const entry = windows.get(key);
  if (!entry || now - entry.start >= windowMs) {
    windows.set(key, { start: now, count: 1 });
    return true;
  }
  if (entry.count >= limit) return false;
  entry.count++;
  return true;
}

export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
}
