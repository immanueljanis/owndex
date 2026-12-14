import { toResponse } from "../../../../lib/http.ts";
import { getLogo } from "../../../../lib/logo.ts";
import { enforceRateLimit } from "../../../../lib/rate-limit.ts";

/**
 * The SVG logo of a brand from Simple Icons, so the browser never calls the CDN. Query: `color`, optional, 6 hex digits,
 * draws the logo in that color. `getLogo` checks the slug and the color, and caches the SVG.
 * This is the one route whose answer a browser may keep: a logo is public and the same for every caller, so it has
 * `Cache-Control: public, max-age=86400` instead of `no-store`. An error answer keeps `no-store`.
 * `X-Content-Type-Options: nosniff` and a Content-Security-Policy with `sandbox` stop the SVG from running script when a
 * browser opens it as a page.
 * Each address may call it 120 times per minute, the read limit of the other read routes. It spends no unit of the shared
 * upstream limit, because it never reaches CoinGecko or Jupiter.
 * Imports use relative paths, not `@/lib`, because lib/logo.test.ts loads this route under `node --test`, which cannot resolve the alias.
 */
export async function GET(req: Request, ctx: { params: Promise<{ slug: string }> }): Promise<Response> {
  try {
    enforceRateLimit(req, "logo");
    const { slug } = await ctx.params;
    const svg = await getLogo(slug, new URL(req.url).searchParams.get("color"));
    return new Response(svg, {
      headers: {
        "content-type": "image/svg+xml",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        "cache-control": "public, max-age=86400",
      },
    });
  } catch (err) {
    return toResponse(err);
  }
}
