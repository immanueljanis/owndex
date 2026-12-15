import { json, readStringFields, toResponse } from "@owndex/core/http.ts";
import { enforceRateLimit } from "@owndex/core/rate-limit.ts";
import { createOrder, realSwapDeps, type OrderInput } from "@owndex/core/swap.ts";

/**
 * Body: `{ wallet, side, mint, amount }`, all strings. `createOrder` validates each value, `side` included. Each
 * address may call it 20 times per hour.
 * Imports use relative paths, not `@/lib`, because packages/core/swap.test.ts loads this route under `node --test`, which cannot
 * resolve the alias.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    await enforceRateLimit(req, "swap-order", 20, 3600000);
    const input = await readStringFields(req, ["wallet", "side", "mint", "amount"]);
    return json(await createOrder(input as OrderInput, realSwapDeps()));
  } catch (err) {
    return toResponse(err);
  }
}
