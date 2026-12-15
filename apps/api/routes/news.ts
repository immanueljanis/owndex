import { json, toResponse } from "@owndex/core/http.ts";
import { getNews } from "@owndex/core/news.ts";
import { DAY_MS } from "@owndex/core/parse.ts";
import { enforceRateLimit, enforceUpstreamLimit } from "@owndex/core/rate-limit.ts";

/**
 * Up to 3 recent news items about one brand. Each address may call it 30 times per minute and 60 times per day, because
 * each uncached brand costs one model call with up to 3 web searches. DeepSeek does not bill the searches, but their
 * results add input tokens. Without the day limit, one address could use the whole
 * default `news` budget of 200 calls per day in about 7 minutes. The day limit is checked last, so a call that an earlier
 * limit refuses does not use one of the 60.
 * Imports use relative paths, not `@/lib`, because packages/core/news.test.ts loads this route under `node --test`, which cannot resolve the alias.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    await enforceRateLimit(req, "news", 30);
    await enforceUpstreamLimit(req);
    await enforceRateLimit(req, "news-day", 60, DAY_MS);
    const { id } = await ctx.params;
    return json(await getNews(id));
  } catch (err) {
    return toResponse(err);
  }
}
