import { json, readStringFields, toResponse } from "@owndex/core/http.ts";
import { enforceRateLimit } from "@owndex/core/rate-limit.ts";
import { executeOrder, realSwapDeps } from "@owndex/core/swap.ts";

/**
 * Body: `{ requestId, signedTransaction }`, both strings.
 * Imports use relative paths, not `@/lib`, because packages/core/swap.test.ts loads this route under `node --test`, which cannot
 * resolve the alias.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    await enforceRateLimit(req, "swap-execute");
    const input = await readStringFields(req, ["requestId", "signedTransaction"]);
    return json(await executeOrder(input, realSwapDeps()));
  } catch (err) {
    return toResponse(err);
  }
}
