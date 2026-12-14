import assert from "node:assert/strict";
import { test } from "node:test";
import type { BestPick, BestResult } from "../best.ts";
import type { BrandData } from "../brand.ts";
import { bestOf, changesOf, easyOf, ifBoughtOf, peopleOf, yearChange } from "./brand-view.ts";

const JUL_2025 = Date.UTC(2025, 6, 9);

function brand(over: Partial<BrandData> = {}): BrandData {
  return {
    id: "coca-cola",
    name: "Coca-Cola",
    symbol: "KO",
    image: null,
    price: { usd: 93.39, change24hPct: 0.81, change7dPct: -3.47, change1yPct: 30.95 },
    chart1y: [],
    ifBought: { fromTs: Date.UTC(2025, 11, 14), fromUsd: 70, nowUsd: 91, sinceFirstPoint: false },
    versions: [],
    liquidity: { mint: "m", reserveUsd: 106928, level: "easy" },
    people: { holders: 7278, holders7dAgo: 7351, perpsVolume24hUsd: 2200000, perpsOpenInterestUsd: 9000000 },
    tradable: true,
    attribution: "Data by CoinGecko",
    ...over,
  };
}

function pick(issuer: string, shares: number): BestPick {
  return { mint: issuer, coinId: issuer, issuer, shares, outAmount: "1" };
}

function result(over: Partial<BestResult> = {}): BestResult {
  return { usd: 5, best: pick("xStocks", 0.0519), others: [], saveUsd: null, refPriceUsd: 96.37, attribution: "Data by CoinGecko", ...over };
}


test("changes show 24 hours, 7 days and 1 year with arrows", () => {
  assert.deepEqual(changesOf(brand()), [
    { label: "24 hours", text: "▲ +0.81%", up: true },
    { label: "7 days", text: "▼ −3.47%", up: false },
    { label: "1 year", text: "▲ +30.95%", up: true },
  ]);
});

test("a brand with less than a year of data shows the change since its first point", () => {
  const young = brand({
    price: { usd: 10, change24hPct: null, change7dPct: null, change1yPct: null },
    ifBought: { fromTs: JUL_2025, fromUsd: 8, nowUsd: 10, sinceFirstPoint: true },
  });
  assert.deepEqual(yearChange(young), { pct: 25, label: "Since Jul 2025" });
  assert.deepEqual(changesOf(young), [{ label: "Since Jul 2025", text: "▲ +25.00%", up: true }]);
});

test("changes with null data are left out and never show NaN", () => {
  const bare = brand({ price: { usd: null, change24hPct: null, change7dPct: null, change1yPct: null }, ifBought: null });
  assert.deepEqual(changesOf(bare), []);
  assert.equal(yearChange(bare), null);
  assert.ok(changesOf(brand({ price: { usd: 1, change24hPct: NaN, change7dPct: 1, change1yPct: null } })).every((c) => !c.text.includes("NaN")));
});

test("if bought: $10 then is worth 10 times now over then", () => {
  const answer = ifBoughtOf({ fromTs: JUL_2025, fromUsd: 80, nowUsd: 92, sinceFirstPoint: false });
  assert.deepEqual(answer, { when: "One year ago", nowUsd: 11.5, text: "$10.00 then is $11.50 today.", up: true });
});

test("if bought: a chart that starts late says since the month it starts", () => {
  const answer = ifBoughtOf({ fromTs: JUL_2025, fromUsd: 100, nowUsd: 90, sinceFirstPoint: true });
  assert.equal(answer?.when, "Since Jul 2025");
  assert.equal(answer?.text, "$10.00 then is $9.00 today.");
  assert.equal(answer?.up, false);
});

test("if bought: null data, a zero start price and a broken price hide the card", () => {
  assert.equal(ifBoughtOf(null), null);
  assert.equal(ifBoughtOf({ fromTs: 1, fromUsd: 0, nowUsd: 5, sinceFirstPoint: false }), null);
  assert.equal(ifBoughtOf({ fromTs: 1, fromUsd: 5, nowUsd: NaN, sinceFirstPoint: false }), null);
});

test("best: two versions name the winner, list both and word the saving", () => {
  const answer = bestOf(brand(), result({ others: [pick("Ondo Finance", 0.0507)], saveUsd: 0.1156 }));
  assert.equal(answer?.headline, "xStocks gives you the most KO for $5.00.");
  assert.equal(answer?.detail, "That is $0.12 more than with Ondo Finance.");
  assert.deepEqual(answer?.rows, [
    { issuer: "xStocks", shares: "0.0519 KO", best: true },
    { issuer: "Ondo Finance", shares: "0.0507 KO", best: false },
  ]);
});

test("best: a saving under one cent is not worded as $0.00 and a missing saving has no line", () => {
  const others = [pick("Ondo Finance", 0.0519)];
  assert.equal(bestOf(brand(), result({ others, saveUsd: 0.002 }))?.detail, "That is less than $0.01 more than with Ondo Finance.");
  assert.equal(bestOf(brand(), result({ others, saveUsd: 0 }))?.detail, null);
  assert.equal(bestOf(brand(), result({ others, saveUsd: null }))?.detail, null);
});

test("best: one version says only one version trades", () => {
  const answer = bestOf(brand(), result());
  assert.equal(answer?.detail, "Only one version trades on Solana.");
  assert.deepEqual(answer?.rows, [{ issuer: "xStocks", shares: "0.0519 KO", best: false }]);
});

test("best: a brand with no tradable version, no answer yet or no pick hides the card", () => {
  assert.equal(bestOf(brand({ tradable: false }), result()), null);
  assert.equal(bestOf(brand(), null), null);
  assert.equal(bestOf(brand(), result({ best: null })), null);
});

test("easy to buy and sell: each level has plain words and a meter", () => {
  const level = (l: BrandData["liquidity"]["level"], tradable = true) => easyOf(brand({ tradable, liquidity: { mint: "m", reserveUsd: 50000, level: l } }));
  assert.deepEqual([level("easy").level, level("easy").title], [3, "Easy to buy and sell"]);
  assert.deepEqual([level("ok").level, level("ok").title], [2, "OK for small amounts"]);
  assert.deepEqual([level("hard").level, level("hard").title], [1, "Hard to trade right now"]);
  assert.deepEqual([level("none").level, level("none").title], [0, "Not tradable"]);
  assert.equal(level("easy").detail, "About $50k is ready to trade on Solana.");
});

test("easy to buy and sell: a brand that is not tradable never says easy", () => {
  const answer = easyOf(brand({ tradable: false, liquidity: { mint: "m", reserveUsd: 106928, level: "easy" } }));
  assert.equal(answer.level, 0);
  assert.equal(answer.title, "Not tradable");
  assert.equal(answer.detail, "There is nothing to trade on Solana right now.");
});

test("easy to buy and sell never uses the word liquidity", () => {
  for (const level of ["easy", "ok", "hard", "none"] as const) {
    const a = easyOf(brand({ liquidity: { mint: null, reserveUsd: 5, level } }));
    assert.ok(!/liquidity/i.test(a.title + a.detail));
  }
});

test("people: holders with the change of the week and the traders line", () => {
  const people = peopleOf(brand());
  assert.deepEqual(people.holders, { text: "7,278 people hold it", trend: { text: "▼ 73 this week", tone: "dn" } });
  assert.equal(people.traders, "Traders moved $2.2M on Coca-Cola bets today.");
});

test("people: a rise, no change, one holder and zero holders", () => {
  const holders = (now: number | null, before: number | null) => peopleOf(brand({ people: { holders: now, holders7dAgo: before, perpsVolume24hUsd: null, perpsOpenInterestUsd: null } })).holders;
  assert.deepEqual(holders(120, 100)?.trend, { text: "▲ 20 this week", tone: "up" });
  assert.deepEqual(holders(100, 100)?.trend, { text: "No change this week", tone: "flat" });
  assert.deepEqual(holders(1, null), { text: "1 person holds it", trend: null });
  assert.deepEqual(holders(0, 4), { text: "No one holds it on Solana yet.", trend: null });
});

test("people: null data leaves the lines out and the text never says perps or open interest", () => {
  const none = peopleOf(brand({ people: { holders: null, holders7dAgo: null, perpsVolume24hUsd: null, perpsOpenInterestUsd: null } }));
  assert.deepEqual(none, { holders: null, traders: null });
  assert.equal(peopleOf(brand({ people: { holders: null, holders7dAgo: null, perpsVolume24hUsd: 0, perpsOpenInterestUsd: 5 } })).traders, null);
  const text = JSON.stringify(peopleOf(brand()));
  assert.ok(!/perps|open interest/i.test(text));
});
