import assert from "node:assert/strict";
import { test } from "node:test";
import type { BestPick, BestResult } from "@owndex/core/best.ts";
import { brandAnswers, type BrandData } from "@owndex/core/brand.ts";
import { bestOf, changesOf, easyOf, factsOf, ifBoughtOf, peopleOf, RAIL_GAP, RAIL_TOP, railTop, type Fact } from "./brand-view.ts";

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
    attribution: "Data by CoinGecko API",
    ...over,
  };
}

/** The answers that `/api/brand/{id}` sends for this brand data. Each test words them and checks the text the page showed before. */
function answers(over: Partial<BrandData> = {}) {
  return brandAnswers(brand(over));
}

function pick(issuer: string, shares: number): BestPick {
  return { mint: issuer, coinId: issuer, issuer, shares, outAmount: "1" };
}

function result(over: Partial<BestResult> = {}): BestResult {
  return { usd: 5, best: pick("xStocks", 0.0519), others: [], saveUsd: null, refPriceUsd: 96.37, attribution: "Data by CoinGecko API", ...over };
}

test("changes show 24 hours, 7 days and 1 year with arrows", () => {
  assert.deepEqual(changesOf(answers().change), [
    { label: "24 hours", text: "▲ +0.81%", up: true },
    { label: "7 days", text: "▼ −3.47%", up: false },
    { label: "1 year", text: "▲ +30.95%", up: true },
  ]);
});

test("a brand with less than a year of data shows the change since its first point", () => {
  const young = answers({
    price: { usd: 10, change24hPct: null, change7dPct: null, change1yPct: null },
    ifBought: { fromTs: JUL_2025, fromUsd: 8, nowUsd: 10, sinceFirstPoint: true },
  });
  assert.deepEqual(changesOf(young.change), [{ label: "Since Jul 2025", text: "▲ +25.00%", up: true }]);
});

test("changes with null data are left out and never show NaN", () => {
  const bare = answers({ price: { usd: null, change24hPct: null, change7dPct: null, change1yPct: null }, ifBought: null });
  assert.deepEqual(changesOf(bare.change), []);
  const broken = answers({ price: { usd: 1, change24hPct: NaN, change7dPct: 1, change1yPct: null } });
  assert.ok(changesOf(broken.change).every((c) => !c.text.includes("NaN")));
});

test("if bought: $10 then is worth 10 times now over then", () => {
  const answer = ifBoughtOf(answers({ ifBought: { fromTs: JUL_2025, fromUsd: 80, nowUsd: 92, sinceFirstPoint: false } }).ifBought);
  assert.deepEqual(answer, { when: "One year ago", nowUsd: 11.5, text: "$10.00 then is $11.50 today.", up: true });
});

test("if bought: a chart that starts late says since the month it starts", () => {
  const answer = ifBoughtOf(answers({ ifBought: { fromTs: JUL_2025, fromUsd: 100, nowUsd: 90, sinceFirstPoint: true } }).ifBought);
  assert.equal(answer?.when, "Since Jul 2025");
  assert.equal(answer?.text, "$10.00 then is $9.00 today.");
  assert.equal(answer?.up, false);
});

test("if bought: null data, a zero start price and a broken price hide the card", () => {
  assert.equal(ifBoughtOf(answers({ ifBought: null }).ifBought), null);
  assert.equal(ifBoughtOf(answers({ ifBought: { fromTs: 1, fromUsd: 0, nowUsd: 5, sinceFirstPoint: false } }).ifBought), null);
  assert.equal(ifBoughtOf(answers({ ifBought: { fromTs: 1, fromUsd: 5, nowUsd: NaN, sinceFirstPoint: false } }).ifBought), null);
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
  const level = (l: BrandData["liquidity"]["level"], tradable = true) => easyOf(answers({ tradable, liquidity: { mint: "m", reserveUsd: 50000, level: l } }).easy);
  assert.deepEqual([level("easy").level, level("easy").title], [3, "Easy to buy and sell"]);
  assert.deepEqual([level("ok").level, level("ok").title], [2, "OK for small amounts"]);
  assert.deepEqual([level("hard").level, level("hard").title], [1, "Hard to trade right now"]);
  assert.deepEqual([level("none").level, level("none").title], [0, "Not tradable"]);
  assert.equal(level("easy").detail, "About $50k is ready to trade on Solana.");
});

test("easy to buy and sell: a brand that is not tradable never says easy", () => {
  const answer = easyOf(answers({ tradable: false, liquidity: { mint: "m", reserveUsd: 106928, level: "easy" } }).easy);
  assert.equal(answer.level, 0);
  assert.equal(answer.title, "Not tradable");
  assert.equal(answer.detail, "There is nothing to trade on Solana right now.");
});

test("easy to buy and sell never uses the word liquidity", () => {
  for (const level of ["easy", "ok", "hard", "none"] as const) {
    const a = easyOf(answers({ liquidity: { mint: null, reserveUsd: 5, level } }).easy);
    assert.ok(!/liquidity/i.test(a.title + a.detail));
  }
});

test("people: holders with the change of the week and the traders line", () => {
  const people = peopleOf("Coca-Cola", answers().people);
  assert.deepEqual(people.holders, { text: "7,278 people hold it", trend: { text: "▼ 73 this week", tone: "dn" } });
  assert.equal(people.traders, "Traders moved $2.2M on Coca-Cola bets today.");
});

test("people: a rise, no change, one holder and zero holders", () => {
  const holders = (now: number | null, before: number | null) =>
    peopleOf("Coca-Cola", answers({ people: { holders: now, holders7dAgo: before, perpsVolume24hUsd: null, perpsOpenInterestUsd: null } }).people).holders;
  assert.deepEqual(holders(120, 100)?.trend, { text: "▲ 20 this week", tone: "up" });
  assert.deepEqual(holders(100, 100)?.trend, { text: "No change this week", tone: "flat" });
  assert.deepEqual(holders(1, null), { text: "1 person holds it", trend: null });
  assert.deepEqual(holders(0, 4), { text: "No one holds it on Solana yet.", trend: null });
});

test("people: null data leaves the lines out and the text never says perps or open interest", () => {
  const none = peopleOf("Coca-Cola", answers({ people: { holders: null, holders7dAgo: null, perpsVolume24hUsd: null, perpsOpenInterestUsd: null } }).people);
  assert.deepEqual(none, { holders: null, traders: null });
  const noVolume = answers({ people: { holders: null, holders7dAgo: null, perpsVolume24hUsd: 0, perpsOpenInterestUsd: 5 } });
  assert.equal(peopleOf("Coca-Cola", noVolume.people).traders, null);
  const text = JSON.stringify(peopleOf("Coca-Cola", answers().people));
  assert.ok(!/perps|open interest/i.test(text));
});

/** The sentence of a fact as the page reads it, with each figure in **bold**. */
function said(fact: Fact): string {
  return fact.parts.map((part, i) => (i % 2 === 1 ? `**${part}**` : part)).join("");
}

function version(issuer: string, mint: string): BrandData["versions"][number] {
  return { coinId: mint, issuer, mint, decimals: 8, priceUsd: 1, reserveUsd: 1, volume24hUsd: 0, tradable: true };
}

test("facts word the year stake, the holders, the traders, the trade level and the versions as plain sentences", () => {
  const facts = factsOf(answers({ versions: [version("xStocks", "a"), version("Ondo", "b"), version("xStocks", "c"), version("Backpack Securities", "d")] }));
  assert.deepEqual(facts.map((f) => [f.id, said(f)]), [
    ["ifBought", "$10 put in one year ago is worth **$13.00** today."],
    ["holders", "**7,278 people** hold it on Solana, 73 fewer than a week ago."],
    ["traders", "Today traders moved **$2.2M** on bets about where its price goes, and **$9M** is still riding on open bets."],
    ["easy", "**Easy to buy and sell**. About $107k is ready to trade on Solana."],
    ["versions", "It comes as **4 token versions**, from xStocks, Ondo and Backpack Securities. Owndex buys the one that gives you the most for your amount."],
  ]);
  assert.equal(facts.find((f) => f.id === "easy")?.meter, 3);
  for (const fact of facts) assert.ok(!/perps|open interest|liquidity/i.test(said(fact)), said(fact));
});

test("facts: a late chart, one holder, a rise and no change, one version and two issuers", () => {
  const late = factsOf(answers({ ifBought: { fromTs: JUL_2025, fromUsd: 50, nowUsd: 45, sinceFirstPoint: true } }));
  assert.equal(said(late[0]), "$10 put in Jul 2025 is worth **$9.00** today.");
  const holders = (now: number, before: number | null) =>
    said(factsOf(answers({ people: { holders: now, holders7dAgo: before, perpsVolume24hUsd: null, perpsOpenInterestUsd: null } })).find((f) => f.id === "holders")!);
  assert.equal(holders(1, 0), "**1 person** holds it on Solana, 1 more than a week ago.");
  assert.equal(holders(120, 120), "**120 people** hold it on Solana, the same as a week ago.");
  assert.equal(holders(1500, null), "**1,500 people** hold it on Solana.");
  assert.equal(holders(0, 3), "No one holds it on Solana yet.");
  const one = factsOf(answers({ versions: [version("xStocks", "a")] })).find((f) => f.id === "versions")!;
  assert.equal(said(one), "It comes as **1 token version**, from xStocks.");
  const two = factsOf(answers({ versions: [version("xStocks", "a"), version("Ondo", "b")] })).find((f) => f.id === "versions")!;
  assert.equal(said(two), "It comes as **2 token versions**, from xStocks and Ondo. Owndex buys the one that gives you the most for your amount.");
});

test("facts leave out a fact with no data and keep the trade level, at 0 when no version trades", () => {
  const bare = factsOf(answers({ ifBought: null, people: { holders: null, holders7dAgo: null, perpsVolume24hUsd: null, perpsOpenInterestUsd: null }, tradable: false }));
  assert.deepEqual(bare.map((f) => [f.id, said(f), f.meter]), [["easy", "**Not tradable**. There is nothing to trade on Solana right now.", 0]]);
  const untradable = factsOf(answers({ tradable: false, versions: [version("xStocks", "a"), version("Ondo", "b")] })).find((f) => f.id === "versions")!;
  assert.equal(said(untradable), "It comes as **2 token versions**, from xStocks and Ondo.");
  const onlyOpen = factsOf(answers({ people: { holders: null, holders7dAgo: null, perpsVolume24hUsd: 0, perpsOpenInterestUsd: 4_100_000 } })).find((f) => f.id === "traders")!;
  assert.equal(said(onlyOpen), "**$4.1M** is riding on open bets about where its price goes.");
  const onlyVolume = factsOf(answers({ people: { holders: null, holders7dAgo: null, perpsVolume24hUsd: 950, perpsOpenInterestUsd: null } })).find((f) => f.id === "traders")!;
  assert.equal(said(onlyVolume), "Today traders moved **$950.00** on bets about where its price goes.");
});

test("the laptop rail sticks under the top bar when it fits, else by its lower edge", () => {
  assert.equal(railTop(900, 700), RAIL_TOP);
  assert.equal(railTop(900, 900 - RAIL_TOP - RAIL_GAP), RAIL_TOP);
  assert.equal(railTop(900, 900 - RAIL_TOP - RAIL_GAP + 1), RAIL_TOP - 1);
  assert.equal(railTop(720, 900), 720 - 900 - RAIL_GAP);
});
