import { json, toResponse } from "@owndex/core/http.ts";
import { getMarket } from "@owndex/core/market.ts";
import { enforceUpstreamLimit } from "@owndex/core/rate-limit.ts";

/**
 * The market data of one brand beyond `/api/brand/{id}` (`getMarket`): what the token is, the price context, the price impact,
 * the adoption over time, the trades of the last 24 hours and the issuer.
 * Has no limit of its own: like brand, it reads CoinGecko for each new id, so the shared upstream limit (30 per minute,
 * 1000 per day) is its limit.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    await enforceUpstreamLimit(req);
    const { id } = await ctx.params;
    return json(await getMarket(id));
  } catch (err) {
    return toResponse(err);
  }
}
