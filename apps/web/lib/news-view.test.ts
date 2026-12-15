import assert from "node:assert/strict";
import { test } from "node:test";
import type { NewsAnswer, NewsItem } from "@owndex/core/news.ts";
import { MESSAGES, type ApiError, type ApiResult } from "./api.ts";
import { NEWS_PROBLEMS, newsView } from "./news-view.ts";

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

test("news items become rows with a short date, a web mark and the CoinGecko credit", () => {
  assert.deepEqual(newsView(ok({ items: [INSIGHT, CG_NEWS, WEB], attribution: "Data by CoinGecko API" })), {
    kind: "items",
    credit: true,
    rows: [
      { title: INSIGHT.title, url: null, source: "CoinGecko", date: "Dec 12", why: INSIGHT.whyItMatters, web: false },
      { title: CG_NEWS.title, url: CG_NEWS.url, source: "Example News", date: "Dec 10", why: null, web: false },
      { title: WEB.title, url: WEB.url, source: "web.example", date: "Dec 13", why: WEB.whyItMatters, web: true },
    ],
  });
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
