import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getBrandMarket } from "./brand.ts";
import { clearCache } from "./cache.ts";
import type { Fetch } from "./cg.ts";
import { AppError } from "./http.ts";
import { activityOf, getMarket, holdersSeries, holdingOf, impactOf, issuerOf, priceContext, seriesOf } from "./market.ts";
import type { RwaEntry } from "./rwa.ts";

const KOX = "XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ";
const KOON = "e6G4pfFcrdKxJuZ4YXixRFfMbpMvgXG2Mjcus71ondo";
const METAX = "Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu";
const DAY = 86400000;

function readFixture(name: string): any {
  return JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8"));
}

const savedKey = process.env.COINGECKO_API_KEY;

beforeEach(() => {
  process.env.COINGECKO_API_KEY = "test-key-value";
  clearCache();
});

after(() => {
  if (savedKey === undefined) delete process.env.COINGECKO_API_KEY;
  else process.env.COINGECKO_API_KEY = savedKey;
});

test("seriesOf sorts by time, keeps both ends and at most the asked number of values", () => {
  const points = Array.from({ length: 200 }, (_, i): [number, number] => [1000 - i, i]);
  const series = seriesOf(points, 10);
  assert.ok(series);
  assert.equal(series.fromTs, 801);
  assert.equal(series.toTs, 1000);
  assert.equal(series.values.length, 10);
  assert.equal(series.values[0], 199);
  assert.equal(series.values[9], 0);
  assert.equal(seriesOf([[1, 5]]), null);
  assert.equal(seriesOf([]), null);
});

test("priceContext reads the 30 and 200 day changes, the 1 year range with the price now, and a short 7 day line", () => {
  const rwa = {
    tokenized_market_data: {
      current_price: 92.47,
      price_change_percentage_30d_in_currency: -7.5523,
      price_change_percentage_200d_in_currency: "15.22508",
      sparkline_in_7d: { price: Array.from({ length: 169 }, (_, i) => 90 + i / 100) },
    },
  };
  const chart: Array<[number, number]> = [[1, 65.64], [2, 100.14], [3, 93]];
  const context = priceContext(rwa, chart);
  assert.equal(context.change30dPct, -7.5523);
  assert.equal(context.change200dPct, 15.22508);
  assert.deepEqual(context.range1y, { lowUsd: 65.64, highUsd: 100.14, nowUsd: 92.47 });
  assert.equal(context.spark7d.length, 56);
  assert.equal(context.spark7d[55], 91.68);
});

test("priceContext puts a price now outside the chart inside the range, and uses the last chart point without a price now", () => {
  assert.deepEqual(priceContext({ tokenized_market_data: { current_price: 120 } }, [[1, 80], [2, 100]]).range1y, { lowUsd: 80, highUsd: 120, nowUsd: 120 });
  assert.deepEqual(priceContext({}, [[1, 80], [2, 100]]).range1y, { lowUsd: 80, highUsd: 100, nowUsd: 100 });
});

test("priceContext gives nulls and an empty line for missing fields and wrong types", () => {
  assert.deepEqual(priceContext(null, []), { change30dPct: null, change200dPct: null, range1y: null, spark7d: [] });
  const wrong = {
    tokenized_market_data: {
      current_price: "abc",
      price_change_percentage_30d_in_currency: "n/a",
      price_change_percentage_200d_in_currency: { pct: 3 },
      sparkline_in_7d: { price: [null, "x", -1, 0, 95, "96.5"] },
    },
  };
  const context = priceContext(wrong, [[1, 0], [2, Number.NaN]]);
  assert.equal(context.change30dPct, null);
  assert.equal(context.change200dPct, null);
  assert.equal(context.range1y, null);
  assert.deepEqual(context.spark7d, [95, 96.5]);
  assert.deepEqual(priceContext({ tokenized_market_data: { sparkline_in_7d: { price: "95,96" } } }, []).spark7d, []);
});

test("holdersSeries reads the weekly holder counts of the real days=max sample", () => {
  const series = holdersSeries(readFixture("holders-max-kox.json"));
  assert.ok(series);
  assert.equal(series.fromTs, Date.parse("2025-09-29T00:00:00.000Z"));
  assert.equal(series.toTs, Date.parse("2026-12-14T00:00:00.000Z"));
  assert.equal(series.values[0], 9);
  assert.equal(series.values[series.values.length - 1], 7291);
  assert.ok(series.values.length <= 52);
});

test("holdersSeries drops bad points and gives null for a missing or wrong body", () => {
  const body = (list: unknown) => ({ data: { attributes: { token_holders_list: list } } });
  const series = holdersSeries(body([["2026-01-01T00:00:00Z", 5], ["not a date", 6], ["2026-01-02T00:00:00Z", "abc"], [20260103, 7], ["2026-01-04T00:00:00Z", -1], ["2026-01-05T00:00:00Z", "8"]]));
  assert.deepEqual(series, { fromTs: Date.parse("2026-01-01T00:00:00Z"), toTs: Date.parse("2026-01-05T00:00:00Z"), values: [5, 8] });
  assert.equal(holdersSeries(null), null);
  assert.equal(holdersSeries({ data: [] }), null);
  assert.equal(holdersSeries(body("7291")), null);
});

test("activityOf adds up the 24 hour trades of the top pools of the real multi sample", () => {
  const body = readFixture("sol-tokens-pools.json");
  assert.deepEqual(activityOf(body, [KOX, KOON, METAX]), { buys: 1370, sells: 1858, traders: 575 });
  assert.deepEqual(activityOf(body, [KOX]), { buys: 300, sells: 291, traders: 91 });
  assert.equal(activityOf(body, [KOON]), null);
});

test("activityOf counts a pool once, matches the quote side too, and reads a bad count as 0", () => {
  const pool = (id: string, base: string, quote: string, h24: unknown) => ({
    id,
    type: "pool",
    attributes: { transactions: { h24 } },
    relationships: { base_token: { data: { id: `solana_${base}` } }, quote_token: { data: { id: `solana_${quote}` } } },
  });
  const body = {
    included: [
      pool("p1", KOX, "usdc", { buys: 3, sells: 4, unique_traders: 5 }),
      pool("p1", KOX, "usdc", { buys: 3, sells: 4, unique_traders: 5 }),
      pool("p2", "usdc", KOX, { buys: "2", sells: -9, unique_traders: "many" }),
      pool("p3", "other", "usdc", { buys: 100, sells: 100, unique_traders: 100 }),
      { ...pool("p4", KOX, "usdc", { buys: 50 }), type: "token" },
      pool("p5", KOX, "usdc", "busy"),
    ],
  };
  assert.deepEqual(activityOf(body, [KOX]), { buys: 5, sells: 4, traders: 5 });
  assert.equal(activityOf({ included: "none" }, [KOX]), null);
  assert.equal(activityOf(null, [KOX]), null);
});

function ticker(over: Record<string, unknown>) {
  return { base: "METAX", target: "USDT", market: { name: "Gate" }, cost_to_move_up_usd: 1000, bid_ask_spread_percentage: 0.2, is_anomaly: false, is_stale: false, ...over };
}

test("impactOf adds up the 2% depth of the Solana pools of the mint, matched by address in any case", () => {
  const body = {
    tickers: [
      ticker({ market: { name: "Raydium (CLMM)" }, base: METAX.toUpperCase(), target: "EPJFWDD5AUFQSSQEM2QN1XZYBAPC8G4WEGGKZWYTDT1V", cost_to_move_up_usd: 18285.4, bid_ask_spread_percentage: 0.603 }),
      ticker({ market: { name: "Meteora" }, base: METAX.toUpperCase(), target: "SO11111111111111111111111111111111111111112", cost_to_move_up_usd: 388 }),
      ticker({ market: { name: "Hadron" }, base: "EPJFWDD5AUFQSSQEM2QN1XZYBAPC8G4WEGGKZWYTDT1V", target: METAX, cost_to_move_up_usd: 268 }),
      ticker({ market: { name: "Raydium (CLMM)" }, base: METAX.toUpperCase(), cost_to_move_up_usd: 374 }),
      ticker({ market: { name: "Kraken" }, base: "METAX", cost_to_move_up_usd: 67032 }),
      ticker({ market: { name: "Orca" }, base: "METAAH6MMZ", cost_to_move_up_usd: 18745 }),
      ticker({ market: { name: "Meteora" }, base: METAX.toUpperCase(), cost_to_move_up_usd: 72, is_stale: true }),
      ticker({ market: { name: "Rialto" }, base: METAX.toUpperCase(), cost_to_move_up_usd: 900, is_anomaly: true }),
    ],
  };
  const impact = impactOf(body, METAX);
  assert.ok(impact);
  assert.equal(Math.round((impact.costUp2PctUsd ?? 0) * 10) / 10, 19315.4);
  assert.equal(impact.spreadPct, 0.603);
  assert.deepEqual(impact.solanaVenues, ["Raydium (CLMM)", "Meteora", "Hadron"]);
  assert.equal(impact.venueCount, 5);
});

test("impactOf ignores bad depths and spreads, and gives null without a usable ticker", () => {
  const body = {
    tickers: [
      ticker({ base: KOX, market: { name: "Orca" }, cost_to_move_up_usd: "358", bid_ask_spread_percentage: -201.5 }),
      ticker({ base: KOX, market: { name: "Raydium" }, cost_to_move_up_usd: "n/a" }),
      ticker({ base: KOX, market: { name: "Byreal" }, cost_to_move_up_usd: 0 }),
      ticker({ base: 42, market: "Gate" }),
      "not a ticker",
    ],
  };
  assert.deepEqual(impactOf(body, KOX), { costUp2PctUsd: 358, spreadPct: null, solanaVenues: ["Orca"], venueCount: 3 });
  assert.deepEqual(impactOf(body, null), { costUp2PctUsd: null, spreadPct: null, solanaVenues: [], venueCount: 3 });
  assert.deepEqual(impactOf({ tickers: [ticker({ base: "KOX" })] }, KOX), { costUp2PctUsd: null, spreadPct: null, solanaVenues: [], venueCount: 1 });
  assert.equal(impactOf({ tickers: [ticker({ is_stale: true })] }, KOX), null);
  assert.equal(impactOf({ tickers: "none" }, KOX), null);
  assert.equal(impactOf(null, KOX), null);
});

test("holdingOf reads the 1:1 claim, the site and the sentence that says what the real xStocks token gives", () => {
  const note = holdingOf(readFixture("info-kox.json"), { issuer: "xStocks" });
  assert.equal(note.symbol, "KOx");
  assert.equal(note.issuer, "xStocks");
  assert.equal(note.backed, true);
  assert.equal(note.dividends, false);
  assert.ok(note.quote?.startsWith("They’re backed 1:1 by the underlying assets"));
  assert.ok((note.quote?.length ?? 0) <= 240);
  assert.equal(note.website, "https://xstocks.com");
});

test("holdingOf reads the reinvested dividends and the first sentence of the real Ondo token", () => {
  const note = holdingOf(readFixture("info-koon.json"), { issuer: "Ondo Finance" });
  assert.equal(note.backed, false);
  assert.equal(note.dividends, true);
  assert.equal(note.quote, "KOon is the Ondo Tokenized version of Coca-Cola, giving tokenholders economic exposure similar to holding KO and reinvesting any dividends.");
  assert.equal(note.website, "https://app.ondo.finance/assets/koon");
});

test("holdingOf reads no text of a token that is not verified, and survives missing fields and wrong types", () => {
  const info = readFixture("info-kox.json");
  info.data.attributes.gt_verified = "true";
  const unverified = holdingOf(info, { issuer: "xStocks" });
  assert.deepEqual([unverified.backed, unverified.dividends, unverified.quote], [false, false, null]);
  assert.equal(unverified.symbol, "KOx");
  assert.deepEqual(holdingOf(null, { issuer: "xStocks" }), { symbol: null, issuer: "xStocks", backed: false, dividends: false, quote: null, website: null });
  const wrong = holdingOf({ data: { attributes: { gt_verified: true, description: 42, websites: "https://x.com", symbol: 7 } } }, { issuer: "X" });
  assert.deepEqual(wrong, { symbol: null, issuer: "X", backed: false, dividends: false, quote: null, website: null });
  const http = holdingOf({ data: { attributes: { websites: ["http://plain.example", "javascript:alert(1)", "https://ok.example"] } } }, { issuer: "X" });
  assert.equal(http.website, "https://ok.example");
});

test("issuerOf reads the name, the CoinGecko logo, the scale and the token count of the real issuer sample", () => {
  assert.deepEqual(issuerOf(readFixture("issuer-xstocks.json")), {
    name: "xStocks",
    logo: "https://coin-images.coingecko.com/categories/images/20712/small/xstock_400x400.jpg?1777808932",
    marketCapUsd: 998399395.6832426,
    volume24hUsd: readFixture("issuer-xstocks.json").volume_24h,
    tokens: 4,
  });
});

test("issuerOf gives null without a name, and drops a logo off CoinGecko and bad figures", () => {
  assert.equal(issuerOf(null), null);
  assert.equal(issuerOf({ name: "" }), null);
  assert.equal(issuerOf({ name: 5 }), null);
  assert.deepEqual(issuerOf({ name: "Ondo", image: { small: "https://evil.example/logo.png" }, market_cap: "big", volume_24h: null, tokens: "906" }), {
    name: "Ondo",
    logo: null,
    marketCapUsd: null,
    volume24hUsd: null,
    tokens: 0,
  });
});

const knownList: RwaEntry[] = [{ id: "coca-cola", symbol: "KO", name: "Coca-Cola", assetType: "stock" }];

function fakeFetch(routes: Record<string, () => Response>) {
  const calls: string[] = [];
  const impl: Fetch = async (input) => {
    const url = new URL(String(input));
    calls.push(`${url.pathname.replace("/api/v3", "")}${url.search}`);
    const path = url.pathname.replace("/api/v3", "");
    const route = Object.entries(routes).find(([prefix]) => path === prefix || (prefix.endsWith("/") && path.startsWith(prefix)));
    return route ? route[1]() : Response.json({ error: "not found" }, { status: 404 });
  };
  return { impl, calls };
}

function koRoutes(over: Record<string, () => Response> = {}) {
  const pools = readFixture("sol-tokens-coca-cola.json");
  pools.included = readFixture("sol-tokens-pools.json").included;
  return {
    "/rwas/coca-cola": () => Response.json(readFixture("rwa-coca-cola.json")),
    "/rwas/coca-cola/market_chart": () => Response.json(readFixture("chart-coca-cola.json")),
    "/onchain/networks/solana/tokens/multi/": () => Response.json(pools),
    [`/onchain/networks/solana/tokens/${KOX}/holders_chart`]: () => Response.json(readFixture("holders-max-kox.json")),
    [`/onchain/networks/solana/tokens/${KOX}/info`]: () => Response.json(readFixture("info-kox.json")),
    "/rwas/coca-cola/tickers": () => Response.json({ tickers: [ticker({ base: KOX.toUpperCase(), market: { name: "Orca" }, cost_to_move_up_usd: 358 })] }),
    "/rwas/issuers/xstocks-ecosystem": () => Response.json(readFixture("issuer-xstocks.json")),
    ...over,
  };
}

test("getMarket after a brand read sends only the 4 new reads, then none while they are cached", async () => {
  const { impl, calls } = fakeFetch(koRoutes());
  await getBrandMarket("coca-cola", { fetch: impl, loadRwaList: async () => knownList });
  const brandCalls = calls.length;
  const market = await getMarket("coca-cola", { fetch: impl, loadRwaList: async () => knownList });
  assert.deepEqual(calls.slice(brandCalls).sort(), [
    `/onchain/networks/solana/tokens/${KOX}/holders_chart?days=max`,
    `/onchain/networks/solana/tokens/${KOX}/info`,
    "/rwas/coca-cola/tickers?depth=true",
    "/rwas/issuers/xstocks-ecosystem",
  ]);
  assert.ok(calls.some((call) => call.startsWith("/rwas/coca-cola?") && call.includes("sparkline=true")));
  assert.ok(calls.some((call) => call.startsWith("/onchain/networks/solana/tokens/multi/") && call.includes("include=top_pools")));
  await getMarket("coca-cola", { fetch: impl, loadRwaList: async () => knownList });
  assert.equal(calls.length, brandCalls + 4);
  assert.deepEqual(market.versions.map((v) => v.mint), [KOX]);
  assert.equal(market.versions[0].holding.symbol, "KOx");
  assert.equal(market.versions[0].holding.backed, true);
  assert.equal(market.versions[0].impact?.costUp2PctUsd, 358);
  assert.equal(market.versions[0].issuer?.name, "xStocks");
  assert.deepEqual(market.activity, { buys: 300, sells: 291, traders: 91 });
  assert.equal(market.adoption.holders?.values.at(-1), 7291);
  assert.ok(market.adoption.marketCap && market.adoption.marketCap.toTs - market.adoption.marketCap.fromTs > 300 * DAY);
  assert.equal(market.attribution, "Data by CoinGecko API");
});

test("getMarket gives null parts when the secondary reads fail, and keeps the rest", async () => {
  const down = () => new Response("down", { status: 500 });
  const { impl } = fakeFetch(
    koRoutes({
      "/rwas/coca-cola/tickers": down,
      [`/onchain/networks/solana/tokens/${KOX}/info`]: down,
      [`/onchain/networks/solana/tokens/${KOX}/holders_chart`]: down,
      "/rwas/issuers/xstocks-ecosystem": down,
    }),
  );
  const market = await getMarket("coca-cola", { fetch: impl, loadRwaList: async () => knownList });
  assert.equal(market.versions[0].impact, null);
  assert.equal(market.versions[0].issuer, null);
  assert.equal(market.adoption.holders, null);
  assert.deepEqual(market.versions[0].holding, { symbol: null, issuer: "xStocks", backed: false, dividends: false, quote: null, website: null });
  assert.ok(market.price.range1y);
  assert.ok(market.adoption.marketCap);
});

test("getMarket refuses a bad id and an unknown id before any CoinGecko call", async () => {
  const { impl, calls } = fakeFetch(koRoutes());
  await assert.rejects(getMarket("BAD", { fetch: impl, loadRwaList: async () => knownList }), (err) => err instanceof AppError && err.code === "INVALID_INPUT");
  await assert.rejects(getMarket("pepsico", { fetch: impl, loadRwaList: async () => knownList }), (err) => err instanceof AppError && err.code === "NOT_FOUND");
  assert.equal(calls.length, 0);
});

function withReserves(koxUsd: string, koonUsd: string) {
  const body = readFixture("sol-tokens-coca-cola.json");
  for (const entry of body.data) entry.attributes.total_reserve_in_usd = entry.attributes.address === KOX ? koxUsd : koonUsd;
  return () => Response.json(body);
}

test("getMarket gives each version with a pool its own note, issuer and impact, most liquid first, and reads holders of the first only", async () => {
  const { impl, calls } = fakeFetch(
    koRoutes({
      "/onchain/networks/solana/tokens/multi/": withReserves("100", "200000"),
      [`/onchain/networks/solana/tokens/${KOON}/info`]: () => Response.json(readFixture("info-koon.json")),
      [`/onchain/networks/solana/tokens/${KOON}/holders_chart`]: () => Response.json(readFixture("holders-max-kox.json")),
      "/rwas/issuers/ondo-tokenized-assets": () => Response.json({ name: "Ondo Finance", tokens: [1, 2] }),
    }),
  );
  const market = await getMarket("coca-cola", { fetch: impl, loadRwaList: async () => knownList });
  assert.deepEqual(market.versions.map((v) => [v.mint, v.holding.issuer, v.issuer?.name, v.holding.dividends]), [
    [KOON, "Ondo Finance", "Ondo Finance", true],
    [KOX, "xStocks", "xStocks", false],
  ]);
  assert.equal(market.versions[0].impact?.costUp2PctUsd, null);
  assert.equal(market.versions[1].impact?.costUp2PctUsd, 358);
  assert.deepEqual(calls.filter((call) => call.includes("holders_chart")), [`/onchain/networks/solana/tokens/${KOON}/holders_chart?days=max`]);
});

test("getMarket notes only the first version and reads no holders when no version has a pool", async () => {
  const { impl, calls } = fakeFetch(koRoutes({ "/onchain/networks/solana/tokens/multi/": withReserves("0", "0.0") }));
  const market = await getMarket("coca-cola", { fetch: impl, loadRwaList: async () => knownList });
  assert.deepEqual(market.versions.map((v) => v.mint), [KOX]);
  assert.equal(market.adoption.holders, null);
  assert.equal(calls.filter((call) => call.includes("holders_chart")).length, 0);
});

test("getMarket notes at most 3 versions with a pool, so a brand with many versions costs at most 3 token info reads", async () => {
  const extra = ["Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"];
  const rwa = readFixture("rwa-coca-cola.json");
  rwa.tokens.push(...extra.map((mint, i) => ({ id: `extra-${i}`, issuer_details: { id: "xstocks-ecosystem", name: "xStocks" }, platforms: { solana: mint } })));
  const multi = readFixture("sol-tokens-coca-cola.json");
  multi.data.push(...extra.map((address) => ({ attributes: { address, total_reserve_in_usd: "500" } })));
  for (const entry of multi.data) entry.attributes.total_reserve_in_usd ??= "500";
  multi.data[1].attributes.total_reserve_in_usd = "400";
  const { impl, calls } = fakeFetch(koRoutes({ "/rwas/coca-cola": () => Response.json(rwa), "/onchain/networks/solana/tokens/multi/": () => Response.json(multi) }));
  const market = await getMarket("coca-cola", { fetch: impl, loadRwaList: async () => knownList });
  assert.equal(market.versions.length, 3);
  assert.equal(market.versions.some((v) => v.mint === KOON), false);
  assert.equal(calls.filter((call) => call.endsWith("/info")).length, 3);
});
