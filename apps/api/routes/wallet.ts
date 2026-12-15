import { json, toResponse } from "@owndex/core/http.ts";
import { enforceRateLimit, enforceUpstreamLimit } from "@owndex/core/rate-limit.ts";
import { getWallet } from "@owndex/core/wallet.ts";

export async function GET(req: Request, ctx: { params: Promise<{ address: string }> }): Promise<Response> {
  try {
    await enforceRateLimit(req, "wallet", 30);
    await enforceUpstreamLimit(req);
    const { address } = await ctx.params;
    return json(await getWallet(address));
  } catch (err) {
    return toResponse(err);
  }
}
