import { brandResponse, getBrand } from "@owndex/core/brand.ts";
import { json, toResponse } from "@owndex/core/http.ts";
import { enforceUpstreamLimit } from "@owndex/core/rate-limit.ts";

/**
 * The brand data with the figures of its five answers (`brandResponse`).
 * Has no limit of its own: the shared upstream limit (30 per minute, 1000 per day) is stricter than any own limit could be.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    await enforceUpstreamLimit(req);
    const { id } = await ctx.params;
    return json(brandResponse(await getBrand(id)));
  } catch (err) {
    return toResponse(err);
  }
}
