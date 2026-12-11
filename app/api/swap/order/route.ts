import { json, readStringFields, toResponse } from "../../../../lib/http.ts";
import { enforceRateLimit } from "../../../../lib/rate-limit.ts";
import { createOrder, realSwapDeps, type OrderInput } from "../../../../lib/swap.ts";

/**
 * Body: `{ wallet, side, mint, amount }`, all strings. `createOrder` validates each value, `side` included. Each
 * address may call it 20 times per hour.
 * Imports use relative paths, not `@/lib`, because lib/swap.test.ts loads this route under `node --test`, which cannot
 * resolve the alias.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    enforceRateLimit(req, "swap-order", 20, 3600000);
    const input = await readStringFields(req, ["wallet", "side", "mint", "amount"]);
    return json(await createOrder(input as OrderInput, realSwapDeps()));
  } catch (err) {
    return toResponse(err);
  }
}
