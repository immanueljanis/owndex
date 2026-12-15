import assert from "node:assert/strict";
import { test } from "node:test";
import { topNews } from "./landing-news.ts";
import type { NewsRow } from "./news-view.ts";

function row(title: string, why: string | null): NewsRow {
  return { title, url: null, source: "CoinGecko", date: null, why, web: false };
}

test("rows with a reason come first, in their own order", () => {
  const rows = [row("a", null), row("b", "why b"), row("c", "why c")];
  assert.deepEqual(topNews(rows, 2).map((r) => r.title), ["b", "c"]);
});

test("a row without a reason fills a free place", () => {
  assert.deepEqual(topNews([row("a", null), row("b", "why b")], 2).map((r) => r.title), ["b", "a"]);
});

test("the list never passes the cap and a cap below one gives none", () => {
  const rows = [row("a", "1"), row("b", "2"), row("c", "3")];
  assert.equal(topNews(rows, 2).length, 2);
  assert.deepEqual(topNews(rows, 0), []);
  assert.deepEqual(topNews([], 2), []);
});
