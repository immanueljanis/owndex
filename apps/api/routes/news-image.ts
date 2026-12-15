import { toResponse } from "@owndex/core/http.ts";
import { getNewsImage } from "@owndex/core/news-image.ts";
import { enforceBudget, enforceRateLimit, enforceSameSite } from "@owndex/core/rate-limit.ts";

/**
 * The image of a news item, so the browser reads images only from the app origin. Query: `url`, the `image` of a news
 * item. `getNewsImage` accepts only https urls on `assets.coingecko.com` and `coin-images.coingecko.com`, and the share
 * images that a news answer named (fetched through `safeFetch`: public addresses only). It follows no redirect, reads at
 * most 2 MB in 5 seconds, sends only a JPEG, PNG, GIF or WEBP body, and keeps each answer.
 * A public image is the same for every caller, so the answer has `Cache-Control: public, max-age=86400`. The content type
 * comes from the first bytes of the body, never from the upstream header. `X-Content-Type-Options: nosniff` and a
 * Content-Security-Policy with `sandbox` stop a browser from running the body as a page. Any error answer is the JSON
 * error body with `no-store`.
 * The limits apply to a store miss only, the one call that reaches the image host: 60 per minute for each address
 * (`news-image`) and 300 per minute for the whole process (`news-image-cdn`). A cross-site browser request gets 403
 * FORBIDDEN first. It spends no unit of the shared upstream limit, because it never calls the CoinGecko API.
 */
export async function GET(req: Request): Promise<Response> {
  try {
    enforceSameSite(req);
    const image = await getNewsImage(new URL(req.url).searchParams.get("url"), {
      beforeFetch: async () => {
        await enforceRateLimit(req, "news-image", 60);
        await enforceBudget("news-image-cdn", 300, 60000);
      },
    });
    return new Response(new Uint8Array(image.body), {
      headers: {
        "content-type": image.type,
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        "cache-control": "public, max-age=86400",
      },
    });
  } catch (err) {
    return toResponse(err);
  }
}
