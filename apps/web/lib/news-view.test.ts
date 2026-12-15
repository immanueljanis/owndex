import assert from "node:assert/strict";
import { test } from "node:test";
import type { NewsAnswer, NewsItem } from "@owndex/core/news.ts";
import { MESSAGES, type ApiError, type ApiResult } from "./api.ts";
import { NEWS_PROBLEMS, cleanTitle, newsView, relativeDay } from "./news-view.ts";

const ok = (data: NewsAnswer): ApiResult<NewsAnswer> => ({ ok: true, data });
const fail = (code: ApiError["code"], status = 500): ApiResult<NewsAnswer> => ({ ok: false, error: { code, message: MESSAGES[code], status } });

const INSIGHT: NewsItem = {
  title: "Coca-Cola beats sales forecasts",
  url: null,
  source: "CoinGecko",
  publishedAt: "2026-12-12T12:00:00.000Z",
  image: null,
  whyItMatters: "Sales grew faster than expected.",
  from: "coingecko",
};
const CG_NEWS: NewsItem = { title: "KO hits a high", url: "https://news.example/ko", source: "Example News", publishedAt: "2026-12-10T08:00:00Z", image: "https://assets.coingecko.com/articles/images/1/large/ko.jpg?1", whyItMatters: null, from: "coingecko" };
const WEB: NewsItem = { title: "New bottle plant", url: "https://web.example/plant", source: "web.example", publishedAt: "2026-12-13T00:00:00.000Z", image: null, whyItMatters: "More plants can mean more sales.", from: "web" };

const NOW = Date.parse("2026-12-15T10:00:00Z");

test("news items become rows with a relative date and its full date, an image path or a source mark, and the CoinGecko credit", () => {
  assert.deepEqual(newsView(ok({ items: [INSIGHT, CG_NEWS, WEB], attribution: "Data by CoinGecko API" }), NOW), {
    kind: "items",
    credit: true,
    rows: [
      {
        title: INSIGHT.title,
        url: null,
        source: "CoinGecko",
        date: { text: "2 days ago", full: "December 12, 2026", iso: "2026-12-12T12:00:00.000Z" },
        why: INSIGHT.whyItMatters,
        web: false,
        insight: true,
        image: null,
      },
      {
        title: CG_NEWS.title,
        url: CG_NEWS.url,
        source: "Example News",
        date: { text: "5 days ago", full: "December 10, 2026", iso: "2026-12-10T08:00:00.000Z" },
        why: null,
        web: false,
        insight: false,
        image: "/api/news-image?url=https%3A%2F%2Fassets.coingecko.com%2Farticles%2Fimages%2F1%2Flarge%2Fko.jpg%3F1",
      },
      {
        title: WEB.title,
        url: WEB.url,
        source: "web.example",
        date: { text: "2 days ago", full: "December 13, 2026", iso: "2026-12-13T00:00:00.000Z" },
        why: WEB.whyItMatters,
        web: true,
        insight: false,
        image: null,
      },
    ],
  });
});

test("relative days: today, a time up to 1 day ahead, yesterday, up to 30 days ago, then the short date", () => {
  const ago = (hours: number) => relativeDay(NOW - hours * 3_600_000, NOW);
  assert.deepEqual(
    [ago(0), ago(23.9), ago(-20), ago(24), ago(47.9), ago(48), ago(30 * 24), ago(31 * 24), ago(-49)],
    ["Today", "Today", "Today", "Yesterday", "Yesterday", "2 days ago", "30 days ago", "Nov 14", "Dec 17"],
  );
});

test("a headline repeated after its source keeps its first part only", () => {
  const repeat = "The Coca-Cola Company at Morgan Stanley Conference: balancing growth By Investing.com - The Coca-Cola Company at Morgan Stanley Conference: balancing";
  assert.equal(cleanTitle(repeat), "The Coca-Cola Company at Morgan Stanley Conference: balancing growth");
  assert.equal(cleanTitle("Apple shares rise By Reuters - a note on iPhone sales"), "Apple shares rise By Reuters - a note on iPhone sales");
  assert.equal(cleanTitle("Nike beats estimates"), "Nike beats estimates");
});

test("a site name at the end of a headline goes when it is after a bar or names the source", () => {
  assert.equal(cleanTitle("This Will Be Apple's Stock Price by 2027 | The Motley Fool", "fool.com"), "This Will Be Apple's Stock Price by 2027");
  assert.equal(cleanTitle("Citi Raises Apple Target Price to $400 - Yonhap Infomax", "en.infomaxai.com"), "Citi Raises Apple Target Price to $400");
  assert.equal(cleanTitle("Coca-Cola beats forecasts - and raises its outlook", "reuters.com"), "Coca-Cola beats forecasts - and raises its outlook");
  assert.equal(cleanTitle("Apple plans a split iPhone lineup - analysts", "gurufocus.com"), "Apple plans a split iPhone lineup - analysts");
});
test("an item without a date keeps its row and has no date", () => {
  const view = newsView(ok({ items: [{ ...WEB, publishedAt: "" }, { ...CG_NEWS, publishedAt: "" }], attribution: "Data by CoinGecko API" }));
  assert.deepEqual(view.kind === "items" && view.rows.map((r) => [r.title, r.date]), [
    [WEB.title, null],
    [CG_NEWS.title, null],
  ]);
});

test("web items only carry no credit", () => {
  const view = newsView(ok({ items: [WEB] }));
  assert.equal(view.kind === "items" && view.credit, false);
});

test("a link that is not http or https is shown as plain text, and a bad date as no date", () => {
  const view = newsView(ok({ items: [{ ...CG_NEWS, url: "javascript:alert(1)", publishedAt: "not a date" }], attribution: "Data by CoinGecko API" }));
  assert.equal(view.kind, "items");
  assert.equal(view.kind === "items" && view.rows[0].url, null);
  assert.equal(view.kind === "items" && view.rows[0].date, null);
});

test("an empty list is the no-news state", () => {
  assert.deepEqual(newsView(ok({ items: [] })), { kind: "empty" });
});

test("BUSY, UPSTREAM_ERROR and CONFIG_MISSING each get their own message and retry rule", () => {
  assert.deepEqual(newsView(fail("BUSY", 503)), { kind: "problem", message: NEWS_PROBLEMS.BUSY.message, retry: false });
  assert.deepEqual(newsView(fail("UPSTREAM_ERROR", 502)), { kind: "problem", message: NEWS_PROBLEMS.UPSTREAM_ERROR.message, retry: true });
  assert.deepEqual(newsView(fail("CONFIG_MISSING", 500)), { kind: "problem", message: NEWS_PROBLEMS.CONFIG_MISSING.message, retry: false });
  assert.equal(new Set(Object.values(NEWS_PROBLEMS).map((p) => p.message)).size, 3);
});

test("any other error keeps the plain message of the API client and offers a retry", () => {
  assert.deepEqual(newsView(fail("RATE_LIMITED", 429)), { kind: "problem", message: MESSAGES.RATE_LIMITED, retry: true });
  assert.deepEqual(newsView(fail("NETWORK", 0)), { kind: "problem", message: MESSAGES.NETWORK, retry: true });
});
