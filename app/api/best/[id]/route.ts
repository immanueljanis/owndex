import { pickBest } from "../../../../lib/best.ts";
import { getBrand } from "../../../../lib/brand.ts";
import { json, toResponse } from "../../../../lib/http.ts";
import { quote } from "../../../../lib/jupiter.ts";
import { enforceRateLimit } from "../../../../lib/rate-limit.ts";
import { getMintInfo } from "../../../../lib/solana.ts";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    enforceRateLimit(req, "best");
    enforceRateLimit(req, "upstream", 30);
    const { id } = await ctx.params;
    const usd = new URL(req.url).searchParams.get("usd");
    const brand = await getBrand(id);
    return json(await pickBest(brand.versions, usd ? Number(usd) : NaN, brand.price.usd, { quote, getMintInfo }));
  } catch (err) {
    return toResponse(err);
  }
}
