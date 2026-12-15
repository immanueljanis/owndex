import { ask, ASK_BODY_BYTES } from "@owndex/core/ask.ts";
import { json, readJson, toResponse } from "@owndex/core/http.ts";
import { DAY_MS } from "@owndex/core/parse.ts";
import { enforceRateLimit, enforceUpstreamLimit } from "@owndex/core/rate-limit.ts";

/**
 * Body: `{ id, question }`, at most 4096 bytes. Each address may call it 20 times per minute and 100 times per day,
 * because each call costs one model request. Without the day limit, one address could use the whole default `ask`
 * budget of 500 calls per day in about 25 minutes. The day limit is checked last, so a call that an earlier limit
 * refuses does not use one of the 100.
 * Imports use relative paths, not `@/lib`, because packages/core/ask.test.ts loads this route under `node --test`,
 * which cannot resolve the alias.
 */
export async function POST(req: Request): Promise<Response> {
  try {
    await enforceRateLimit(req, "ask", 20);
    await enforceUpstreamLimit(req);
    await enforceRateLimit(req, "ask-day", 100, DAY_MS);
    const body = await readJson(req, ASK_BODY_BYTES);
    return json(await ask(body));
  } catch (err) {
    return toResponse(err);
  }
}
