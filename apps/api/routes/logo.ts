import { AppError, toResponse } from "@owndex/core/http.ts";
import { getLogo } from "@owndex/core/logo.ts";
import { enforceBudget, enforceRateLimit, enforceSameSite } from "@owndex/core/rate-limit.ts";

/**
 * The SVG logo of a brand from Simple Icons, so the browser never calls the CDN. Query: `color`, optional, 6 hex digits,
 * draws the logo in that color. `getLogo` checks the slug and the color, and caches the SVG.
 * This is the one route whose answer a browser may keep: a logo is public and the same for every caller, so it has
 * `Cache-Control: public, max-age=86400` instead of `no-store`. A missing logo (404) has `public, max-age=600`, the time the server
 * keeps the miss, so a tile of a brand without a logo does not ask again on each mount. Any other error answer keeps `no-store`.
 * `X-Content-Type-Options: nosniff` and a Content-Security-Policy with `sandbox` stop the SVG from running script when a
 * browser opens it as a page.
 * The limits apply to a cache miss only, the one call that reaches the CDN: 60 per minute for each address (`logo`) and
 * 300 per minute for the whole process (`logo-cdn`). A cache hit is a map lookup, so one landing page load (31 logos) from many
 * users behind one address spends no unit once the logos are cached. A refused miss gives 429 RATE_LIMITED or 503 BUSY.
 * A cross-site browser request gets 403 FORBIDDEN first, as on every route. It spends no unit of the shared upstream limit, because it never reaches CoinGecko or Jupiter.
 * Imports use relative paths, not `@/lib`, because packages/core/logo.test.ts loads this route under `node --test`, which cannot resolve the alias.
 */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string }> }): Promise<Response> {
  try {
    enforceSameSite(req);
    const { slug } = await ctx.params;
    const svg = await getLogo(slug, new URL(req.url).searchParams.get("color"), {
      beforeFetch: async () => {
        await enforceRateLimit(req, "logo", 60);
        await enforceBudget("logo-cdn", 300, 60000);
      },
    });
    return new Response(svg, {
      headers: {
        "content-type": "image/svg+xml",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        "cache-control": "public, max-age=86400",
      },
    });
  } catch (err) {
    const res = toResponse(err);
    if (err instanceof AppError && err.code === "NOT_FOUND") res.headers.set("cache-control", "public, max-age=600");
    return res;
  }
}
