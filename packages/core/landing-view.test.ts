import assert from "node:assert/strict";
import { test } from "node:test";
import type { BrandData } from "./brand.ts";
import { brandCard, clamp01, downsample, easeWord, sparkPath, storyAt, storyStep, wallStep } from "./landing-view.ts";

function brand(over: Partial<BrandData["price"]> = {}, chart: Array<[number, number]> = [[1, 10], [2, 12]]): BrandData {
  return {
    id: "coca-cola",
    name: "Coca-Cola",
    symbol: "KO",
    image: null,
    price: { usd: 69.12, change24hPct: 0.84, change7dPct: null, change1yPct: 11.4, ...over },
    chart1y: chart,
    ifBought: null,
    versions: [],
    liquidity: { mint: null, reserveUsd: 250000, level: "easy" },
    people: { holders: null, holders7dAgo: null, perpsVolume24hUsd: null, perpsOpenInterestUsd: null },
    tradable: false,
    attribution: "Data by CoinGecko API",
  };
}

test("a brand with a price becomes a card with its chart values", () => {
  const card = brandCard(brand());
  assert.deepEqual(card, {
    id: "coca-cola",
    name: "Coca-Cola",
    symbol: "KO",
    price: 69.12,
    change24hPct: 0.84,
    change1yPct: 11.4,
    series: [10, 12],
    level: "easy",
  });
});

test("a brand without a price gives no card", () => {
  assert.equal(brandCard(brand({ usd: null })), null);
  assert.equal(brandCard(brand({ usd: Number.NaN })), null);
});

test("downsample keeps the first and the last value and the cap", () => {
  const values = Array.from({ length: 365 }, (_, i) => i);
  const out = downsample(values, 52);
  assert.equal(out.length, 52);
  assert.equal(out[0], 0);
  assert.equal(out[51], 364);
  assert.deepEqual(downsample([1, 2, 3], 52), [1, 2, 3]);
});

test("sparkPath draws a line from the low to the high value", () => {
  const path = sparkPath([1, 3, 2], 100, 40, 0);
  assert.deepEqual(path, { line: "M0.0 40.0 L50.0 0.0 L100.0 20.0", area: "M0.0 40.0 L50.0 0.0 L100.0 20.0 L100 40 L0 40 Z", end: { x: 100, y: 20 } });
});

test("sparkPath gives null for a short series and a middle line for a flat one", () => {
  assert.equal(sparkPath([5], 100, 40), null);
  assert.equal(sparkPath([], 100, 40), null);
  assert.equal(sparkPath([5, 5], 100, 40)?.line, "M0.0 20.0 L100.0 20.0");
});

test("the ease word is plain for every level", () => {
  assert.deepEqual([easeWord("easy"), easeWord("ok"), easeWord("hard"), easeWord("none")], ["Yes", "Mostly", "Not really", "No"]);
});

test("the story steps change at the scroll marks", () => {
  assert.deepEqual([0, 0.31, 0.32, 0.47, 0.48, 0.63, 0.64, 0.81, 0.82, 1].map(storyStep), [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
});

test("the wall steps split the scroll in three and stay in range", () => {
  assert.deepEqual([-1, 0, 0.33, 0.34, 0.66, 0.67, 1, 2].map(wallStep), [0, 0, 0, 1, 1, 2, 2, 2]);
  assert.equal(clamp01(-3), 0);
  assert.equal(clamp01(7), 1);
});

test("a picked story step scrolls to a point inside that step, after the caption shows", () => {
  for (let k = 0; k < 5; k++) assert.equal(storyStep(storyAt(k)), k);
  assert.ok(storyAt(0) >= 0.18);
  assert.equal(storyAt(-1), storyAt(0));
  assert.equal(storyAt(9), storyAt(4));
});
