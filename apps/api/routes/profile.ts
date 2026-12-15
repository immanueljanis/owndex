import { json, toResponse } from "@owndex/core/http.ts";
import { getProfile } from "@owndex/core/profile.ts";
import { enforceRateLimit } from "@owndex/core/rate-limit.ts";

/**
 * The profile of the company of one brand, written by the model (`getProfile`). The profile is cached per brand for
 * 7 days, so almost every call is a cache hit with no model call. The keys come only from the RWA list, so a caller can
 * cause at most one call per brand per 7 days for a good answer, or one per 10 minutes for an answer without a profile,
 * and the `profile` budget caps all calls. Thus the route keeps only its own limit (30 per minute per address) and needs
 * no day limit. It reads the cached RWA list, not a brand from CoinGecko, so it spends no unit of the
 * shared upstream limit.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    await enforceRateLimit(req, "profile", 30);
    const { id } = await ctx.params;
    return json(await getProfile(id));
  } catch (err) {
    return toResponse(err);
  }
}
