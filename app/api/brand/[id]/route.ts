import { getBrand } from "../../../../lib/brand.ts";
import { json, toResponse } from "../../../../lib/http.ts";
import { enforceRateLimit } from "../../../../lib/rate-limit.ts";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    enforceRateLimit(req, "brand");
    enforceRateLimit(req, "upstream", 30);
    const { id } = await ctx.params;
    return json(await getBrand(id));
  } catch (err) {
    return toResponse(err);
  }
}
