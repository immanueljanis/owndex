import { getBest } from "../../../../lib/best.ts";
import { getBrand } from "../../../../lib/brand.ts";
import { json, toResponse } from "../../../../lib/http.ts";
import { quote } from "../../../../lib/jupiter.ts";
import { enforceRateLimit, enforceUpstreamLimit } from "../../../../lib/rate-limit.ts";
import { getMintInfo } from "../../../../lib/solana.ts";

/**
 * Query: `usd`, a plain decimal of 1 to 10000 with at most 6 decimals. `getBest` checks it before any upstream call.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    enforceRateLimit(req, "best");
    enforceUpstreamLimit(req);
    const { id } = await ctx.params;
    const usd = new URL(req.url).searchParams.get("usd") ?? "";
    return json(await getBest(id, usd, { getBrand, quote, getMintInfo }));
  } catch (err) {
    return toResponse(err);
  }
}
