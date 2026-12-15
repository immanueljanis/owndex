import { cached } from "./cache.ts";
import type { Fetch } from "./cg.ts";
import { AppError, readText } from "./http.ts";
import { DAY_MS } from "./parse.ts";

const CDN = "https://cdn.simpleicons.org";
const SLUG = /^[a-z0-9]{1,64}$/;
const COLOR = /^[0-9a-fA-F]{6}$/;
const ROOT_FILL = /^<svg fill="#[0-9a-fA-F]{3,8}"/;
const MAX_SVG_BYTES = 100 * 1024;
const TIMEOUT_MS = 5000;
const MISSING_TTL_MS = 10 * 60 * 1000;
const FAILED_TTL_MS = 60 * 1000;

type Loaded = { svg: string } | { failure: AppError };

/** True for a Simple Icons slug that `/api/logo/{slug}` accepts: 1 to 64 characters of a-z and 0-9. */
export function isLogoSlug(value: unknown): value is string {
  return typeof value === "string" && SLUG.test(value);
}

/**
 * Fetches one logo from the CDN. A 404 throws NOT_FOUND. Any other failure throws UPSTREAM_ERROR with fixed text:
 * a failed request, a redirect, a timeout after 5 seconds, another status, a body over 100 KB, or a body that does not start with `<svg`.
 * A failed request logs one fixed line, `logo: cdn request failed`.
 */
async function fetchLogo(slug: string, doFetch: Fetch): Promise<string> {
  let res: Response;
  try {
    res = await doFetch(`${CDN}/${slug}`, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
  } catch {
    console.error("logo: cdn request failed");
    throw new AppError("UPSTREAM_ERROR", "Logo request failed");
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw res.status === 404 ? new AppError("NOT_FOUND", "No logo for this slug") : new AppError("UPSTREAM_ERROR", "Logo request failed");
  }
  const svg = await readText(res, MAX_SVG_BYTES).catch(() => {
    throw new AppError("UPSTREAM_ERROR", "Logo response was too large or failed");
  });
  if (!svg.startsWith("<svg")) throw new AppError("UPSTREAM_ERROR", "Logo response was not an SVG");
  return svg;
}

/**
 * Returns the Simple Icons SVG of `slug`, drawn in `color` when it is given.
 * `slug` must be 1 to 64 characters of a-z and 0-9, and `color` must be 6 hex digits without `#`. Each check throws INVALID_INPUT
 * before any cache lookup or upstream call.
 * The SVG is cached per slug, not per color: a logo for 24 hours, a missing logo (NOT_FOUND) for 10 minutes and any other failure
 * for 1 minute, so a bad slug or an outage does not send one CDN request per caller.
 * `beforeFetch` runs on a cache miss only, before the CDN request. The route passes the limits there, so a cache hit spends no unit.
 * When it throws, the load is dropped from the cache and the next call tries again. Those limits bound the CDN requests and the
 * cache keys that random slugs can add: at most the process-wide miss budget per minute, each kept for at most 10 minutes. The color goes into the `fill` of the root `<svg>` element, the one place where the CDN puts the brand color.
 * A logo whose root has no such `fill` keeps the color of the CDN.
 */
export async function getLogo(
  slug: string,
  color: string | null,
  deps: { fetch?: Fetch; beforeFetch?: () => void | Promise<void> } = {},
): Promise<string> {
  if (!isLogoSlug(slug)) throw new AppError("INVALID_INPUT", "slug must be 1 to 64 characters: a-z and 0-9");
  if (color !== null && !COLOR.test(color)) throw new AppError("INVALID_INPUT", "color must be 6 hex digits");
  const loaded = await cached<Loaded>(
    `logo:${slug}`,
    (r) => ("svg" in r ? DAY_MS : r.failure.code === "NOT_FOUND" ? MISSING_TTL_MS : FAILED_TTL_MS),
    async () => {
      await deps.beforeFetch?.();
      try {
        return { svg: await fetchLogo(slug, deps.fetch ?? fetch) };
      } catch (err) {
        if (err instanceof AppError) return { failure: err };
        throw err;
      }
    },
  );
  if ("failure" in loaded) throw loaded.failure;
  return color === null ? loaded.svg : loaded.svg.replace(ROOT_FILL, `<svg fill="#${color}"`);
}
