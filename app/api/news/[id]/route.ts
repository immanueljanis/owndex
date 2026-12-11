import { json, toResponse } from "../../../../lib/http.ts";
import { getNews } from "../../../../lib/news.ts";
import { enforceRateLimit } from "../../../../lib/rate-limit.ts";

/**
 * Up to 3 recent news items about one brand. Each address may call it 30 times per minute and 60 times per day, because
 * each uncached brand costs one Claude call with paid web searches. Without the day limit, one address could use the whole
 * default `news` budget of 200 calls per day in about 7 minutes.
 * Imports use relative paths, not `@/lib`, because lib/news.test.ts loads this route under `node --test`, which cannot resolve the alias.
 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    enforceRateLimit(req, "news", 30);
    enforceRateLimit(req, "news-day", 60, 86400000);
    enforceRateLimit(req, "upstream", 30);
    const { id } = await ctx.params;
    return json(await getNews(id));
  } catch (err) {
    return toResponse(err);
  }
}
