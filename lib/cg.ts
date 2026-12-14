import { AppError } from "./http.ts";
import { cached } from "./cache.ts";
import { intEnv, requireEnv } from "./env.ts";
import { DAY_MS } from "./parse.ts";
import { enforceBudget } from "./rate-limit.ts";

export type Fetch = typeof fetch;

export const ATTRIBUTION = "Data by CoinGecko API";

const BASE_URL = "https://pro-api.coingecko.com/api/v3";
const TIMEOUT_MS = 8000;
const DEFAULT_MINUTE_CAP = 400;
const DEFAULT_DAILY_CAP = 15000;
const FAILURE_TTL_MS = 10 * 1000;

type Settled<T> = { value: T } | { failure: AppError };

/**
 * Runs `request` and turns an UPSTREAM_ERROR or a NOT_FOUND into a value, so `cached` can keep it.
 * Any other error, a BUSY included, passes on and is never kept.
 */
async function settle<T>(request: () => Promise<T>): Promise<Settled<T>> {
  try {
    return { value: await request() };
  } catch (err) {
    if (err instanceof AppError && (err.code === "UPSTREAM_ERROR" || err.code === "NOT_FOUND")) return { failure: err };
    throw err;
  }
}

async function request<T>(url: string, doFetch: Fetch, key: string): Promise<T> {
  await enforceBudget("coingecko", intEnv("CG_MINUTE_CAP", DEFAULT_MINUTE_CAP), 60000);
  await enforceBudget("coingecko-day", intEnv("CG_DAILY_CAP", DEFAULT_DAILY_CAP), DAY_MS);
  let res: Response;
  try {
    res = await doFetch(url, { headers: { "x-cg-pro-api-key": key }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new AppError("UPSTREAM_ERROR", "CoinGecko request failed");
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new AppError(res.status === 404 ? "NOT_FOUND" : "UPSTREAM_ERROR", `CoinGecko request failed (${res.status})`);
  }
  try {
    return (await res.json()) as T;
  } catch {
    throw new AppError("UPSTREAM_ERROR", "CoinGecko response was not valid JSON");
  }
}

/**
 * Sends one GET to the CoinGecko Pro API and returns the parsed JSON body.
 * The key goes only in the `x-cg-pro-api-key` header, never in the URL.
 * The URL always ends in a query string, because the API answers 404 to a bare path.
 * A 404 maps to NOT_FOUND. Any other failure, a timeout or a body that is not JSON maps to UPSTREAM_ERROR.
 * Error messages are fixed text: they never carry the upstream body or the URL.
 * With `ttlMs` the result is cached by full URL, so callers must pass a bounded set of URLs.
 * With `ttlMs`, an UPSTREAM_ERROR or a NOT_FOUND is cached for 10 seconds, so an outage does not send a request and spend a budget unit
 * for each caller. A BUSY answer is never cached. Without `ttlMs` nothing is cached, a failure included.
 * Each call that reaches the upstream (not a cache hit) spends one unit of the process-wide budget of `CG_MINUTE_CAP` calls per minute (default 400)
 * and one unit of the budget of `CG_DAILY_CAP` calls per UTC day (default 15000), which the day counts keep (`enforceBudget`).
 * The minute budget is checked first, so a call that it refuses spends no daily unit.
 * When a budget is used up, or the day counts fail, the call throws BUSY and sends nothing.
 */
export async function cgGet<T>(
  path: string,
  params: Record<string, string | number | boolean> = {},
  opts: { fetch?: Fetch; ttlMs?: number } = {},
): Promise<T> {
  const key = requireEnv("COINGECKO_API_KEY");
  const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const url = `${BASE_URL}${path}?${query}`;
  const doFetch = opts.fetch ?? fetch;
  if (opts.ttlMs === undefined) return request<T>(url, doFetch, key);
  const ttlMs = opts.ttlMs;
  const settled = await cached(url, (r) => ("failure" in r ? FAILURE_TTL_MS : ttlMs), () => settle(() => request<T>(url, doFetch, key)));
  if ("failure" in settled) throw settled.failure;
  return settled.value;
}
