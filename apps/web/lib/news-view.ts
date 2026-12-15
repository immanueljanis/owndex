import type { NewsAnswer, NewsItem } from "@owndex/core/news.ts";
import { DAY_MS } from "@owndex/core/parse.ts";
import type { ApiResult } from "./api.ts";

/**
 * The date of a news row: `text` is the relative day that the row shows ("Today", "Yesterday", "3 days ago"), `full` is
 * the whole date for the hover title and screen readers ("December 12, 2026", UTC), and `iso` goes into `<time dateTime>`.
 */
export type NewsDate = { text: string; full: string; iso: string };

/**
 * One news row of the brand page. `url` is null for a CoinGecko insight, which has no link, and for any link that is not
 * http or https. `date` is null when the date does not parse, and the row then shows no date. `image` is the same-origin
 * `/api/news-image` path of the item image (CoinGecko, or the share image of a web page), or null; a row without an image
 * shows the CoinGecko symbol for an insight (`insight`), else no picture.
 */
export type NewsRow = {
  title: string;
  url: string | null;
  source: string;
  date: NewsDate | null;
  why: string | null;
  web: boolean;
  insight: boolean;
  image: string | null;
};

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

/**
 * The relative day of a time: "Today" under 1 day old (a time up to 1 day ahead included), "Yesterday" under 2 days,
 * "N days ago" up to 30 days, and the short date (`Dec 12`, UTC) beyond that or further ahead.
 */
export function relativeDay(ms: number, now: number): string {
  const days = Math.floor((now - ms) / DAY_MS);
  if (days >= -1 && days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days > 1 && days <= 30) return `${days} days ago`;
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function dateOf(item: NewsItem, now: number): NewsDate | null {
  const ms = Date.parse(item.publishedAt);
  if (!Number.isFinite(ms)) return null;
  const full = new Date(ms).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  return { text: relativeDay(ms, now), full, iso: new Date(ms).toISOString() };
}

/**
 * Some feeds repeat the headline after the source, as in "Title By Investing.com - Title". The repeat is dropped only when
 * the part after the dash starts like the part before the source. A site name at the end ("Title | The Motley Fool", or
 * "Title - Yonhap Infomax" when a word of it is in `source`, the host) goes too, since the row shows the source already.
 */
export function cleanTitle(title: string, source = ""): string {
  const m = /^(.+?)\s+By\s+[^-]{1,40}?\s+-\s+(.+)$/.exec(title.trim());
  if (m) {
    const head = m[1].trim();
    if (m[2].toLowerCase().startsWith(head.slice(0, 24).toLowerCase())) return head;
  }
  const tail = /^(.{20,}?)\s+(\||-|–|—)\s+([^|–—-]{2,40})$/.exec(title.trim());
  if (!tail) return title;
  const host = source.toLowerCase().replace(/[^a-z0-9]/g, "");
  const words = tail[3].toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);
  return tail[2] === "|" || words.some((w) => host.includes(w)) ? tail[1].trim() : title;
}

function rowOf(item: NewsItem, now: number): NewsRow {
  const url = item.url && /^https?:\/\//i.test(item.url) ? item.url : null;
  return {
    title: cleanTitle(item.title, item.source),
    url,
    source: item.source,
    date: dateOf(item, now),
    why: item.whyItMatters,
    web: item.from === "web",
    insight: item.from === "coingecko" && item.url === null,
    image: item.image ? `/api/news-image?url=${encodeURIComponent(item.image)}` : null,
  };
}

/**
 * Maps the answer of `/api/news/{id}` to the state of the news card, with the dates relative to `now`.
 * An empty list is the no-news state. BUSY, UPSTREAM_ERROR and CONFIG_MISSING get their own message; any other error keeps
 * the plain message of the API client and offers a retry.
 */
export function newsView(result: ApiResult<NewsAnswer>, now = Date.now()): NewsView {
  if (!result.ok) {
    const known = NEWS_PROBLEMS[result.error.code as keyof typeof NEWS_PROBLEMS];
    return { kind: "problem", ...(known ?? { message: result.error.message, retry: true }) };
  }
  const items = Array.isArray(result.data.items) ? result.data.items : [];
  if (items.length === 0) return { kind: "empty" };
  return { kind: "items", rows: items.map((item) => rowOf(item, now)), credit: !!result.data.attribution };
}
