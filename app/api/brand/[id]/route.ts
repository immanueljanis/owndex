import { getBrand } from "@/lib/brand.ts";
import { json, toResponse } from "@/lib/http.ts";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const { id } = await ctx.params;
    return json(await getBrand(id));
  } catch (err) {
    return toResponse(err);
  }
}
