import { getBest } from "../../../../lib/best.ts";
import { getBrand } from "../../../../lib/brand.ts";
import { json, toResponse } from "../../../../lib/http.ts";
import { quote } from "../../../../lib/jupiter.ts";
import { enforceUpstreamLimit } from "../../../../lib/rate-limit.ts";
import { getMintInfo } from "../../../../lib/solana.ts";

/**
 * Query: `usd`, a plain decimal of 1 to 10000 with at most 6 decimals. `getBest` checks it before any upstream call.
 * Has no limit of its own: the shared upstream limit (30 per minute, 1000 per day) is stricter than any own limit could be.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    enforceUpstreamLimit(req);
    const { id } = await ctx.params;
    const usd = new URL(req.url).searchParams.get("usd") ?? "";
    return json(await getBest(id, usd, { getBrand, quote, getMintInfo }));
  } catch (err) {
    return toResponse(err);
  }
}
