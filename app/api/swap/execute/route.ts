import { json, readStringFields, toResponse } from "@/lib/http.ts";
import { enforceRateLimit } from "@/lib/rate-limit.ts";
import { executeOrder, realSwapDeps } from "@/lib/swap.ts";

/**
 * Body: `{ requestId, signedTransaction }`, both strings.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    enforceRateLimit(req, "swap-execute");
    const input = await readStringFields(req, ["requestId", "signedTransaction"]);
    return json(await executeOrder(input, realSwapDeps()));
  } catch (err) {
    return toResponse(err);
  }
}
