import type { NewsAnswer, NewsItem } from "@owndex/core/news.ts";
import type { ApiResult } from "./api.ts";

/**
 * One news row of the brand page. `url` is null for a CoinGecko insight, which has no link, and for any link that is not
 * http or https. `date` is a short date for a CoinGecko item and the age text of the search for a web item. It is null when
 * the item has no date, and the row then shows no date and no separator.
 */
export type NewsRow = { title: string; url: string | null; source: string; date: string | null; why: string | null; web: boolean };

/**
 * What the news card shows after the call. `credit` is true when the answer carries the CoinGecko attribution.
 * `problem` is an error state: `retry` is false where a second try right away cannot help.
 */
export type NewsView =
  | { kind: "items"; rows: NewsRow[]; credit: boolean }
  | { kind: "empty" }
  | { kind: "problem"; message: string; retry: boolean };

/** The plain message and the retry rule of the error codes that the news route documents. */
export const NEWS_PROBLEMS = {
  BUSY: { message: "News is busy right now. Check back later.", retry: false },
  UPSTREAM_ERROR: { message: "The news sources are not answering. Try again in a moment.", retry: true },
  CONFIG_MISSING: { message: "News is not set up here yet.", retry: false },
} as const;

/** The date of one item: an ISO time becomes `Dec 12` (UTC), a web age text such as "2 days ago" stays as it is. */
function dateOf(item: NewsItem): string | null {
  if (!item.publishedAt) return null;
  if (item.from === "web") return item.publishedAt;
  const ms = Date.parse(item.publishedAt);
  return Number.isFinite(ms) ? new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : null;
}

function rowOf(item: NewsItem): NewsRow {
  return {
    title: item.title,
    url: item.url && /^https?:\/\//i.test(item.url) ? item.url : null,
    source: item.source,
    date: dateOf(item),
    why: item.whyItMatters,
    web: item.from === "web",
  };
}

/**
 * Maps the answer of `/api/news/{id}` to the state of the news card.
 * An empty list is the no-news state. BUSY, UPSTREAM_ERROR and CONFIG_MISSING get their own message; any other error keeps
 * the plain message of the API client and offers a retry.
 */
export function newsView(result: ApiResult<NewsAnswer>): NewsView {
  if (!result.ok) {
    const known = NEWS_PROBLEMS[result.error.code as keyof typeof NEWS_PROBLEMS];
    return { kind: "problem", ...(known ?? { message: result.error.message, retry: true }) };
  }
  const items = Array.isArray(result.data.items) ? result.data.items : [];
  if (items.length === 0) return { kind: "empty" };
  return { kind: "items", rows: items.map(rowOf), credit: !!result.data.attribution };
}
