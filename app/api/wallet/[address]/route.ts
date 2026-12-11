import { json, toResponse } from "../../../../lib/http.ts";
import { enforceRateLimit, enforceUpstreamLimit } from "../../../../lib/rate-limit.ts";
import { getWallet } from "../../../../lib/wallet.ts";

export async function GET(req: Request, ctx: { params: Promise<{ address: string }> }): Promise<Response> {
  try {
    enforceRateLimit(req, "wallet", 30);
    enforceUpstreamLimit(req);
    const { address } = await ctx.params;
    return json(await getWallet(address));
  } catch (err) {
    return toResponse(err);
  }
}
