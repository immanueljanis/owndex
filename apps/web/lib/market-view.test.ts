import assert from "node:assert/strict";
import { test } from "node:test";
import type { MarketView, VersionMarket } from "@owndex/core/market.ts";
import { boughtVersion,
  easeTile,
  holdingLine,
  issuerSize,
  moreRows,
  pastTile,
  productsOf,
  rangeView,
  yearChange, knownForLogos } from "./market-view.ts";

const SEP_2025 = Date.UTC(2025, 8, 29);
const JUL_2025 = Date.UTC(2025, 6, 9);

function version(mint: string, over: Partial<VersionMarket> = {}): VersionMarket {
  return {
    mint,
    holding: { symbol: "KOx", issuer: "xStocks", backed: true, dividends: false, quote: null, website: null },
    issuer: null,
    impact: { costUp2PctUsd: 1988, spreadPct: 0.6077, solanaVenues: ["Raydium (CLMM)", "Orca"], venueCount: 12 },
    ...over,
  };
}

function market(over: Partial<MarketView> = {}): MarketView {
  return {
    id: "coca-cola",
    versions: [version("kox"), version("koon")],
    price: { change30dPct: -7.41, change200dPct: 15.79, range1y: { lowUsd: 67.61, highUsd: 100.14, nowUsd: 92.96 }, spark7d: [95, 94, 93] },
    adoption: { marketCap: { fromTs: Date.UTC(2025, 11, 15), toTs: Date.UTC(2026, 11, 14), values: [3502940, 1838968] }, holders: null },
    activity: { buys: 302, sells: 297, traders: 94 },
    attribution: "Data by CoinGecko API",
    ...over,
  };
}

test("rangeView words the place of the price in its 1-year range by thirds", () => {
  assert.deepEqual(rangeView({ lowUsd: 67.61, highUsd: 100.14, nowUsd: 92.96 }), { at: (92.96 - 67.61) / (100.14 - 67.61), word: "Near its 1-year high", low: "$67.61", high: "$100.14" });
  assert.equal(rangeView({ lowUsd: 0, highUsd: 90, nowUsd: 45 })?.word, "Mid-range for the year");
  assert.equal(rangeView({ lowUsd: 0, highUsd: 90, nowUsd: 20 })?.word, "Near its 1-year low");
  assert.equal(rangeView({ lowUsd: 0, highUsd: 90, nowUsd: 60 })?.word, "Mid-range for the year");
  assert.equal(rangeView({ lowUsd: 5, highUsd: 5, nowUsd: 5 })?.at, 0.5);
  assert.equal(rangeView({ lowUsd: 10, highUsd: 20, nowUsd: 25 })?.at, 1);
  assert.equal(rangeView({ lowUsd: 10, highUsd: 20, nowUsd: 5 })?.at, 0);
  assert.equal(rangeView(null), null);
});

test("yearChange words the change over the year, or since the first month of the line", () => {
  assert.deepEqual(yearChange({ pct: 30.89, sinceTs: null }), { label: "1 year", text: "▲ +30.9%", up: true });
  assert.deepEqual(yearChange({ pct: -5, sinceTs: JUL_2025 }), { label: "Since Jul 2025", text: "▼ −5.0%", up: false });
  assert.equal(yearChange(null), null);
});

test("boughtVersion picks the version of the best pick, else the most liquid", () => {
  const view = market();
  assert.equal(boughtVersion(view, "koon")?.mint, "koon");
  assert.equal(boughtVersion(view, "other")?.mint, "kox");
  assert.equal(boughtVersion(view, null)?.mint, "kox");
  assert.equal(boughtVersion({ versions: [] }, null), null);
  assert.equal(boughtVersion(null, "kox"), null);
});

test("holdingLine says backed 1:1 only for a backed token, and adds reinvested dividends", () => {
  const note = version("kox").holding;
  assert.deepEqual(holdingLine(note, "Coca-Cola"), { symbol: "KOx", text: "Backed 1:1 by a real Coca-Cola share, so it moves with the stock.", sign: "=" });
  assert.deepEqual(holdingLine({ ...note, symbol: "KOon", backed: false, dividends: true }, "Coca-Cola"), {
    symbol: "KOon",
    text: "Follows the price of Coca-Cola stock, without a share behind it. Dividends are reinvested.",
    sign: "≈",
  });
  assert.equal(holdingLine({ ...note, symbol: null, backed: false }, "Meta").text, "Follows the price of Meta stock, without a share behind it.");
});

test("issuerSize says the money held and the token count, and nothing without a market cap", () => {
  assert.equal(issuerSize({ name: "xStocks", logo: null, marketCapUsd: 1007084042, volume24hUsd: null, tokens: 906 }), "$1B held in 906 tokens");
  assert.equal(issuerSize({ name: "X", logo: null, marketCapUsd: 42821755, volume24hUsd: null, tokens: 1 }), "$42.8M held in 1 token");
  assert.equal(issuerSize({ name: "X", logo: null, marketCapUsd: 5000, volume24hUsd: null, tokens: 0 }), "$5k held");
  assert.equal(issuerSize({ name: "X", logo: null, marketCapUsd: null, volume24hUsd: null, tokens: 9 }), null);
  assert.equal(issuerSize({ name: "X", logo: null, marketCapUsd: 0, volume24hUsd: null, tokens: 9 }), null);
});

test("productsOf reads products, and turns the names of a profile cached before products into products without a line or logo", () => {
  const products = [{ name: "Instagram", about: "Photos and short videos.", slug: "instagram" }];
  assert.deepEqual(productsOf({ knownFor: ["Instagram"], products }), products);
  assert.deepEqual(productsOf({ knownFor: ["Facebook", "WhatsApp"] }), [
    { name: "Facebook", about: null, slug: null },
    { name: "WhatsApp", about: null, slug: null },
  ]);
});

test("easeTile words the level as the landing does and says what buy moves the price 2%", () => {
  assert.deepEqual(easeTile({ level: 3, reserveUsd: 111000 }, 1988), { value: "Yes", level: 3, caption: "A $2k buy moves the price 2%" });
  assert.deepEqual(easeTile({ level: 2, reserveUsd: 20000 }, null), { value: "Mostly", level: 2, caption: "About $20k is ready to trade" });
  assert.equal(easeTile({ level: 1, reserveUsd: 500 }, 0).caption, "About $500.00 is ready to trade");
  assert.deepEqual(easeTile({ level: 0, reserveUsd: null }, 1988), { value: "No", level: 0, caption: "Nothing to trade on Solana now" });
});

test("pastTile puts the stake and the value on one scale", () => {
  assert.deepEqual(pastTile({ stakeUsd: 10, valueUsd: 13.09, up: true, sinceTs: null }), { label: "$10 a year ago", value: "$13.09", stake: 10 / 13.09, now: 1, up: true });
  assert.deepEqual(pastTile({ stakeUsd: 10, valueUsd: 8, up: false, sinceTs: JUL_2025 }), { label: "$10 in Jul 2025", value: "$8.00", stake: 1, now: 0.8, up: false });
  assert.equal(pastTile(null), null);
});

test("moreRows lists the holders, the traders today, the money in the tokens, the 200 day change, the gap, the venues and the bets, and leaves out what is missing", () => {
  const people = { holders: 1, holdersChange7d: null, perpsVolume24hUsd: 17600000, perpsOpenInterestUsd: 7600000 };
  assert.deepEqual(moreRows(people, market(), version("kox")), [
    { label: "Traders today", value: "94" },
    { label: "Held as tokens, since Dec 2025", value: "$1.8M", line: [3502940, 1838968] },
    { label: "Change over 200 days", value: "▲ +15.8%" },
    { label: "Gap between buy and sell price", value: "0.61%" },
    { label: "Traded on", value: "12 venues, 2 on Solana" },
    { label: "Bets on its price today", value: "$17.6M" },
    { label: "Open bets now", value: "$7.6M" },
  ]);
  const bare = market({ price: { ...market().price, change200dPct: null }, adoption: { marketCap: null, holders: null }, activity: null });
  const lone = version("x", { impact: { costUp2PctUsd: null, spreadPct: null, solanaVenues: [], venueCount: 1 } });
  assert.deepEqual(moreRows({ ...people, perpsVolume24hUsd: null, perpsOpenInterestUsd: null }, bare, lone), [{ label: "Traded on", value: "1 venue" }]);
  assert.deepEqual(moreRows({ ...people, perpsVolume24hUsd: null, perpsOpenInterestUsd: null }, bare, null), []);
  const held = market({ adoption: { marketCap: null, holders: { count: 44110, versions: 2, series: null } }, activity: { buys: 0, sells: 0, traders: 0 } });
  assert.deepEqual(moreRows({ ...people, perpsVolume24hUsd: null, perpsOpenInterestUsd: null }, { ...held, price: bare.price }, null), [
    { label: "Holders on Solana", value: "44,110", tip: "Adds up 2 versions on Solana, so one wallet that holds two of them counts twice." },
  ]);
});

test("knownForLogos keeps the order, shows each slug once, and gives null without a slug", () => {
  const p = (name: string, slug: string | null) => ({ name, about: null, slug });
  assert.deepEqual(knownForLogos([p("Facebook", "facebook"), p("Quest", "meta"), p("Threads", null), p("Meta AI", "meta")]), ["facebook", "meta", null, null]);
  assert.deepEqual(knownForLogos([]), []);
});
