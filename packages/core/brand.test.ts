import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AppError } from "./http.ts";
import { clearCache } from "./cache.ts";
import type { Fetch } from "./cg.ts";
import { USDC_MINT, parseUsd, type Quote } from "./jupiter.ts";
import { brandAnswers, brandResponse, getBrand as getBrandLive, getBrandMarket, ifBoughtFrom, liquidityLevel, type BrandData } from "./brand.ts";
import type { RwaEntry } from "./rwa.ts";

const KOX_MINT = "XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ";
const KOON_MINT = "e6G4pfFcrdKxJuZ4YXixRFfMbpMvgXG2Mjcus71ondo";
const NOW = Date.parse("2026-12-11T04:50:00Z");
const DAY = 86400000;

function readFixture(name: string): any {
  return JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8"));
}

const rwaKo = readFixture("rwa-coca-cola.json");
const rwaSbux = readFixture("rwa-starbucks.json");
const chartKo = readFixture("chart-coca-cola.json");
const solKo = readFixture("sol-tokens-coca-cola.json");
const solSbux = readFixture("sol-tokens-starbucks.json");
const holdersKox = readFixture("holders-kox.json");

const savedKey = process.env.COINGECKO_API_KEY;

beforeEach(() => {
  process.env.COINGECKO_API_KEY = "test-key-value";
  clearCache();
});

after(() => {
  if (savedKey === undefined) delete process.env.COINGECKO_API_KEY;
  else process.env.COINGECKO_API_KEY = savedKey;
});

function fakeFetch(routes: Record<string, unknown>) {
  const calls: string[] = [];
  const impl: Fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    const path = new URL(url).pathname.replace("/api/v3", "");
    for (const [prefix, body] of Object.entries(routes)) {
      if (path === prefix || (prefix.endsWith("/") && path.startsWith(prefix))) {
        return typeof body === "function" ? body() : Response.json(body);
      }
    }
    return Response.json({ error: "not found" }, { status: 404 });
  };
  return { impl, calls };
}

function koRoutes(extra: Record<string, unknown> = {}) {
  return {
    "/rwas/coca-cola": rwaKo,
    "/rwas/coca-cola/market_chart": chartKo,
    "/onchain/networks/solana/tokens/multi/": solKo,
    [`/onchain/networks/solana/tokens/${KOX_MINT}/holders_chart`]: holdersKox,
    ...extra,
  };
}

function sbuxRoutes() {
  return {
    "/rwas/starbucks": rwaSbux,
    "/rwas/starbucks/market_chart": chartKo,
    "/onchain/networks/solana/tokens/multi/": solSbux,
  };
}

function fakeQuote(answer: (mint: string) => Quote | null | Error) {
  const calls: { inputMint: string; outputMint: string; amount: bigint }[] = [];
  const impl = async (p: { inputMint: string; outputMint: string; amount: bigint }) => {
    calls.push(p);
    const result = answer(p.outputMint);
    if (result instanceof Error) throw result;
    return result;
  };
  return { impl, calls };
}

const goodQuote: Quote = { inAmount: 1000000n, outAmount: 1018489n, priceImpactPct: -0.001, routeLabels: ["Whirlpool"] };

function series(days: number): Array<[number, number]> {
  return Array.from({ length: days + 1 }, (_, i): [number, number] => [NOW - (days - i) * DAY, 100 + i]);
}

function isAppError(code: string) {
  return (err: unknown) => err instanceof AppError && err.code === code;
}

const knownList: RwaEntry[] = [
  { id: "coca-cola", symbol: "KO", name: "Coca-Cola", assetType: "stock" },
  { id: "starbucks", symbol: "SBUX", name: "Starbucks", assetType: "stock" },
];

type BrandDeps = NonNullable<Parameters<typeof getBrandLive>[1]>;

function getBrand(id: string, deps: BrandDeps = {}) {
  return getBrandLive(id, { loadRwaList: async () => knownList, ...deps });
}

test("liquidityLevel uses the Owndex thresholds", () => {
  assert.equal(liquidityLevel(100000), "easy");
  assert.equal(liquidityLevel(99999.99), "ok");
  assert.equal(liquidityLevel(10000), "ok");
  assert.equal(liquidityLevel(9999), "hard");
  assert.equal(liquidityLevel(0.01), "hard");
  assert.equal(liquidityLevel(0), "none");
});

test("ifBoughtFrom uses the point one year back", () => {
  const chart = series(400);
  const result = ifBoughtFrom(chart, NOW);
  assert.ok(result);
  assert.equal(result.sinceFirstPoint, false);
  assert.ok(result.fromTs >= NOW - 365 * DAY);
  assert.ok(result.fromTs < NOW - 364 * DAY);
  assert.equal(result.fromUsd, chart.find((p) => p[0] === result.fromTs)?.[1]);
  assert.equal(result.nowUsd, chart[chart.length - 1][1]);
});

test("ifBoughtFrom falls back to the first point", () => {
  const chart = series(100);
  const result = ifBoughtFrom(chart, NOW);
  assert.ok(result);
  assert.equal(result.sinceFirstPoint, true);
  assert.equal(result.fromTs, chart[0][0]);
  assert.equal(result.fromUsd, chart[0][1]);
  assert.equal(result.nowUsd, chart[chart.length - 1][1]);
});

test("ifBoughtFrom returns null for an empty chart", () => {
  assert.equal(ifBoughtFrom([], NOW), null);
});

test("getBrand marks Coca-Cola tradable", async () => {
  const { impl } = fakeFetch(koRoutes());
  const q = fakeQuote(() => goodQuote);
  const brand = await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  const reserve = Number(solKo.data[0].attributes.total_reserve_in_usd);
  assert.equal(brand.id, "coca-cola");
  assert.equal(brand.name, "Coca-Cola");
  assert.equal(brand.symbol, "KO");
  assert.match(brand.image ?? "", /^https:\/\/coin-images\.coingecko\.com\//);
  assert.equal(brand.tradable, true);
  assert.equal(brand.attribution, "Data by CoinGecko API");
  assert.deepEqual(brand.liquidity, { mint: KOX_MINT, reserveUsd: reserve, level: liquidityLevel(reserve) });
  assert.deepEqual(
    brand.versions.map((v) => [v.mint, v.tradable]),
    [
      [KOX_MINT, true],
      [KOON_MINT, false],
    ],
  );
  assert.deepEqual(brand.versions[0], {
    coinId: "coca-cola-xstock",
    issuer: "xStocks",
    mint: KOX_MINT,
    decimals: 8,
    priceUsd: 96.3654989052,
    reserveUsd: reserve,
    volume24hUsd: 44086.1705582072,
    tradable: true,
  });
  assert.deepEqual(brand.versions[1], {
    coinId: "coca-cola-ondo-tokenized-stock",
    issuer: "Ondo Finance",
    mint: KOON_MINT,
    decimals: 9,
    priceUsd: null,
    reserveUsd: 0,
    volume24hUsd: 0,
    tradable: false,
  });
  assert.deepEqual(q.calls, [{ inputMint: USDC_MINT, outputMint: KOX_MINT, amount: 1000000n }]);
});

test("getBrand reads price and changes from CoinGecko and the chart", async () => {
  const { impl } = fakeFetch(koRoutes());
  const brand = await getBrand("coca-cola", { fetch: impl, quote: fakeQuote(() => goodQuote).impl, now: () => NOW });
  assert.equal(brand.price.usd, 93.9516546780142);
  assert.equal(brand.price.change24hPct, -0.65601);
  assert.ok(Math.abs((brand.price.change7dPct ?? NaN) - (93.81076175800636 / 95.71313473299656 - 1) * 100) < 1e-9);
  assert.equal(brand.chart1y.length, 366);
  assert.deepEqual(brand.chart1y[0], [1765411200000, 70.5176519348559]);
  assert.deepEqual(brand.ifBought, {
    fromTs: 1765497600000,
    fromUsd: 69.40383106231661,
    nowUsd: 93.81076175800636,
    sinceFirstPoint: false,
  });
  assert.ok(Math.abs((brand.price.change1yPct ?? NaN) - (93.81076175800636 / 69.40383106231661 - 1) * 100) < 1e-9);
});

test("getBrand takes change7dPct from the chart point 7 days back", async () => {
  const chart = series(30);
  const { impl } = fakeFetch(koRoutes({ "/rwas/coca-cola/market_chart": { tokenized_prices: chart } }));
  const brand = await getBrand("coca-cola", { fetch: impl, quote: fakeQuote(() => goodQuote).impl, now: () => NOW });
  const from = chart.find((p) => p[0] >= NOW - 7 * DAY) as [number, number];
  const last = chart[chart.length - 1];
  assert.ok(Math.abs((brand.price.change7dPct ?? NaN) - (last[1] / from[1] - 1) * 100) < 1e-9);
  assert.equal(brand.ifBought?.sinceFirstPoint, true);
  assert.equal(brand.price.change1yPct, null);
});

test("getBrand returns no 7 day change when the chart is shorter than 7 days", async () => {
  const { impl } = fakeFetch(koRoutes({ "/rwas/coca-cola/market_chart": { tokenized_prices: series(3) } }));
  const brand = await getBrand("coca-cola", { fetch: impl, quote: fakeQuote(() => goodQuote).impl, now: () => NOW });
  assert.equal(brand.price.change7dPct, null);
  assert.equal(brand.price.change1yPct, null);
  assert.equal(brand.ifBought?.sinceFirstPoint, true);
});

test("getBrand marks Starbucks not tradable without a quote call", async () => {
  const { impl, calls } = fakeFetch(sbuxRoutes());
  const q = fakeQuote(() => goodQuote);
  const brand = await getBrand("starbucks", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.equal(brand.tradable, false);
  assert.equal(brand.liquidity.level, "none");
  assert.equal(brand.liquidity.mint, null);
  assert.equal(brand.liquidity.reserveUsd, 0);
  assert.equal(q.calls.length, 0);
  assert.equal(brand.versions.length, 2);
  assert.ok(brand.versions.every((v) => !v.tradable && v.reserveUsd === 0 && v.priceUsd === null));
  assert.equal(brand.people.holders, null);
  assert.equal(brand.people.holders7dAgo, null);
  assert.ok(!calls.some((url) => url.includes("holders_chart")));
});

test("getBrand reads holders and perps data", async () => {
  const { impl } = fakeFetch(koRoutes());
  const brand = await getBrand("coca-cola", { fetch: impl, quote: fakeQuote(() => goodQuote).impl, now: () => NOW });
  assert.deepEqual(brand.people, {
    holders: 7317,
    holders7dAgo: 7425,
    perpsVolume24hUsd: 23774887.569190055,
    perpsOpenInterestUsd: 6954622.976482369,
  });
});

test("getBrand returns null perps fields when the asset has no perps data", async () => {
  const { impl } = fakeFetch(koRoutes({ "/rwas/coca-cola": { ...rwaKo, perps_market_data: null } }));
  const brand = await getBrand("coca-cola", { fetch: impl, quote: fakeQuote(() => goodQuote).impl, now: () => NOW });
  assert.equal(brand.people.perpsVolume24hUsd, null);
  assert.equal(brand.people.perpsOpenInterestUsd, null);
});

test("getBrand keeps the brand when the holders request fails", async () => {
  const failing = () => Response.json({ error: "slow down" }, { status: 429 });
  const { impl } = fakeFetch(koRoutes({ [`/onchain/networks/solana/tokens/${KOX_MINT}/holders_chart`]: failing }));
  const brand = await getBrand("coca-cola", { fetch: impl, quote: fakeQuote(() => goodQuote).impl, now: () => NOW });
  assert.equal(brand.people.holders, null);
  assert.equal(brand.people.holders7dAgo, null);
  assert.equal(brand.tradable, true);
});

test("getBrand maps a CoinGecko 404 for a listed id to NOT_FOUND", async () => {
  const { impl } = fakeFetch({});
  const listed: RwaEntry[] = [{ id: "no-such-brand", symbol: "NSB", name: "No Such Brand", assetType: "stock" }];
  await assert.rejects(
    getBrand("no-such-brand", { fetch: impl, quote: fakeQuote(() => null).impl, loadRwaList: async () => listed }),
    isAppError("NOT_FOUND"),
  );
});

test("getBrand rejects an id that is not in the RWA list with NOT_FOUND and no CoinGecko call", async () => {
  const { impl, calls } = fakeFetch(koRoutes());
  const q = fakeQuote(() => goodQuote);
  for (let attempt = 0; attempt < 3; attempt++) {
    await assert.rejects(getBrand("no-such-brand", { fetch: impl, quote: q.impl }), isAppError("NOT_FOUND"));
  }
  assert.ok(!calls.some((url) => url.includes("/rwas/no-such-brand")));
  assert.equal(calls.length, 0);
  assert.equal(q.calls.length, 0);
});

test("getBrand reads the RWA list through the given fetch when no loader is given", async () => {
  const list = [{ id: "coca-cola", symbol: "ko", name: "Coca-Cola", asset_type: "stock" }];
  const { impl, calls } = fakeFetch(koRoutes({ "/rwas/list": list }));
  const q = fakeQuote(() => goodQuote);
  const brand = await getBrandLive("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.equal(brand.id, "coca-cola");
  await assert.rejects(getBrandLive("no-such-brand", { fetch: impl, quote: q.impl }), isAppError("NOT_FOUND"));
  assert.equal(calls.filter((url) => new URL(url).pathname.endsWith("/rwas/list")).length, 1);
  assert.ok(!calls.some((url) => url.includes("/rwas/no-such-brand")));
});

test("getBrand maps an RWA list outage to UPSTREAM_ERROR and makes no brand call", async () => {
  const { impl, calls } = fakeFetch(koRoutes());
  const down = async () => {
    throw new AppError("UPSTREAM_ERROR", "CoinGecko request failed (503)");
  };
  await assert.rejects(getBrand("coca-cola", { fetch: impl, quote: fakeQuote(() => goodQuote).impl, loadRwaList: down }), isAppError("UPSTREAM_ERROR"));
  assert.equal(calls.length, 0);
});

test("getBrand rejects a bad id with INVALID_INPUT before any call", async () => {
  const { impl, calls } = fakeFetch(koRoutes());
  const q = fakeQuote(() => goodQuote);
  for (const id of ["", "Coca-Cola", "coca cola", "../coca-cola", "coca-cola/x", "coca-cola?x=1", "a".repeat(101)]) {
    await assert.rejects(getBrand(id, { fetch: impl, quote: q.impl }), isAppError("INVALID_INPUT"));
  }
  assert.equal(calls.length, 0);
  assert.equal(q.calls.length, 0);
});

test("getBrand makes a version not tradable when its quote has no route or throws", async () => {
  const withTwoPools = structuredClone(solKo);
  withTwoPools.data[1].attributes.total_reserve_in_usd = "2500.5";
  const { impl } = fakeFetch(koRoutes({ "/onchain/networks/solana/tokens/multi/": withTwoPools }));
  const noRoute = fakeQuote((mint) => (mint === KOX_MINT ? goodQuote : null));
  const first = await getBrand("coca-cola", { fetch: impl, quote: noRoute.impl, now: () => NOW });
  assert.deepEqual(
    first.versions.map((v) => [v.mint, v.tradable]),
    [
      [KOX_MINT, true],
      [KOON_MINT, false],
    ],
  );
  assert.equal(first.tradable, true);
  clearCache();
  const throwing = fakeQuote((mint) => (mint === KOX_MINT ? goodQuote : new AppError("UPSTREAM_ERROR", "Jupiter request failed (429)")));
  const second = await getBrand("coca-cola", { fetch: impl, quote: throwing.impl, now: () => NOW });
  assert.deepEqual(
    second.versions.map((v) => [v.mint, v.tradable]),
    [
      [KOX_MINT, true],
      [KOON_MINT, false],
    ],
  );
  assert.deepEqual(throwing.calls.map((c) => c.outputMint), [KOX_MINT, KOON_MINT]);
});

test("getBrand still returns when every quote throws", async () => {
  const { impl } = fakeFetch(koRoutes());
  const q = fakeQuote(() => new AppError("UPSTREAM_ERROR", "Jupiter request failed (503)"));
  const brand = await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.equal(brand.tradable, false);
  assert.equal(brand.versions[0].tradable, false);
  assert.equal(brand.liquidity.mint, KOX_MINT);
});

test("getBrand quotes versions one after another", async () => {
  const withTwoPools = structuredClone(solKo);
  withTwoPools.data[1].attributes.total_reserve_in_usd = "2500.5";
  const { impl } = fakeFetch(koRoutes({ "/onchain/networks/solana/tokens/multi/": withTwoPools }));
  let running = 0;
  let peak = 0;
  const impl2 = async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    return goodQuote;
  };
  await getBrand("coca-cola", { fetch: impl, quote: impl2, now: () => NOW });
  assert.equal(peak, 1);
});

test("getBrand sorts versions by reserve, highest first", async () => {
  const swapped = structuredClone(solKo);
  swapped.data[1].attributes.total_reserve_in_usd = "500000";
  const { impl } = fakeFetch(
    koRoutes({
      "/onchain/networks/solana/tokens/multi/": swapped,
      [`/onchain/networks/solana/tokens/${KOON_MINT}/holders_chart`]: holdersKox,
    }),
  );
  const brand = await getBrand("coca-cola", { fetch: impl, quote: fakeQuote(() => goodQuote).impl, now: () => NOW });
  assert.deepEqual(brand.versions.map((v) => v.mint), [KOON_MINT, KOX_MINT]);
  assert.deepEqual(brand.liquidity, { mint: KOON_MINT, reserveUsd: 500000, level: "easy" });
});

test("getBrand puts only valid mint strings in request paths", async () => {
  const hostile = structuredClone(rwaKo);
  hostile.tokens[1].platforms.solana = "../../admin?x=1";
  const { impl, calls } = fakeFetch(koRoutes({ "/rwas/coca-cola": hostile }));
  const brand = await getBrand("coca-cola", { fetch: impl, quote: fakeQuote(() => goodQuote).impl, now: () => NOW });
  assert.deepEqual(brand.versions.map((v) => v.mint), [KOX_MINT]);
  assert.ok(calls.every((url) => !url.includes("admin")));
  const multi = calls.find((url) => url.includes("/tokens/multi/")) ?? "";
  assert.ok(multi.includes(`/multi/${KOX_MINT}?`));
});

test("getBrand skips the onchain calls when the asset has no Solana mint", async () => {
  const noSolana = structuredClone(rwaKo);
  for (const token of noSolana.tokens) delete token.platforms.solana;
  const { impl, calls } = fakeFetch({ "/rwas/coca-cola": noSolana, "/rwas/coca-cola/market_chart": chartKo });
  const q = fakeQuote(() => goodQuote);
  const brand = await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.deepEqual(brand.versions, []);
  assert.deepEqual(brand.liquidity, { mint: null, reserveUsd: 0, level: "none" });
  assert.equal(brand.tradable, false);
  assert.equal(calls.filter((url) => url.includes("/onchain/")).length, 0);
  assert.equal(q.calls.length, 0);
});

test("getBrand maps a CoinGecko outage on the mint prices to UPSTREAM_ERROR", async () => {
  const { impl } = fakeFetch(koRoutes({ "/onchain/networks/solana/tokens/multi/": () => Response.json({}, { status: 503 }) }));
  await assert.rejects(getBrand("coca-cola", { fetch: impl, quote: fakeQuote(() => goodQuote).impl }), isAppError("UPSTREAM_ERROR"));
});

test("getBrand caches the result for 60 seconds", async () => {
  const { impl, calls } = fakeFetch(koRoutes());
  const q = fakeQuote(() => goodQuote);
  await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  const after1 = calls.length;
  await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.equal(calls.length, after1);
  assert.equal(q.calls.length, 1);
});

const START = Date.UTC(2026, 11, 11, 9);

test("getBrand probes Jupiter again 10 seconds after a throw and does not load CoinGecko again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const { impl, calls } = fakeFetch(koRoutes());
  let limited = true;
  const q = fakeQuote(() => (limited ? new AppError("UPSTREAM_ERROR", "Jupiter request failed (429)") : goodQuote));
  const first = await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.equal(first.tradable, false);
  assert.equal(q.calls.length, 1);
  const coinGeckoCalls = calls.length;
  t.mock.timers.tick(9_999);
  assert.deepEqual(await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW }), first);
  assert.equal(q.calls.length, 1);
  limited = false;
  t.mock.timers.tick(1);
  const second = await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.equal(q.calls.length, 2);
  assert.equal(second.tradable, true);
  assert.equal(second.versions[0].tradable, true);
  assert.equal(calls.length, coinGeckoCalls);
});

test("getBrand treats a quote that answers BUSY as a probe that threw", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const { impl } = fakeFetch(koRoutes());
  let busy = true;
  const q = fakeQuote(() => (busy ? new AppError("BUSY", "Service is busy, try again later") : goodQuote));
  assert.equal((await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW })).tradable, false);
  busy = false;
  t.mock.timers.tick(10_000);
  assert.equal((await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW })).tradable, true);
  assert.equal(q.calls.length, 2);
});

test("getBrand keeps a probe that answered for 60 seconds, a no-route answer included, and the brand with it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const { impl, calls } = fakeFetch(koRoutes());
  const q = fakeQuote(() => null);
  const first = await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.equal(first.tradable, false);
  const coinGeckoCalls = calls.length;
  t.mock.timers.tick(59_999);
  assert.deepEqual(await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW }), first);
  assert.equal(q.calls.length, 1);
  assert.equal(calls.length, coinGeckoCalls);
  t.mock.timers.tick(1);
  await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.equal(q.calls.length, 2);
  assert.ok(calls.length > coinGeckoCalls);
});

test("getBrand probes each version on its own, so a throw on one mint leaves the answer of the other mint alone", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const withTwoPools = structuredClone(solKo);
  withTwoPools.data[1].attributes.total_reserve_in_usd = "2500.5";
  const { impl } = fakeFetch(koRoutes({ "/onchain/networks/solana/tokens/multi/": withTwoPools }));
  let limited = true;
  const q = fakeQuote((mint) => (mint === KOON_MINT && limited ? new AppError("UPSTREAM_ERROR", "Jupiter request failed (429)") : goodQuote));
  const first = await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.deepEqual(first.versions.map((v) => [v.mint, v.tradable]), [[KOX_MINT, true], [KOON_MINT, false]]);
  limited = false;
  t.mock.timers.tick(10_000);
  const second = await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.deepEqual(second.versions.map((v) => [v.mint, v.tradable]), [[KOX_MINT, true], [KOON_MINT, true]]);
  assert.deepEqual(q.calls.map((c) => c.outputMint), [KOX_MINT, KOON_MINT, KOON_MINT]);
});

test("getBrand keeps a brand whose holders call failed for 60 seconds, like one with no holder chart", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: START });
  const holdersPath = `/onchain/networks/solana/tokens/${KOX_MINT}/holders_chart`;
  const q = fakeQuote(() => goodQuote);
  for (const status of [503, 404]) {
    clearCache();
    const fake = fakeFetch(koRoutes({ [holdersPath]: () => Response.json({}, { status }) }));
    const brand = await getBrand("coca-cola", { fetch: fake.impl, quote: q.impl, now: () => NOW });
    assert.equal(brand.people.holders, null);
    const callsAfterLoad = fake.calls.length;
    t.mock.timers.tick(59_999);
    await getBrand("coca-cola", { fetch: fake.impl, quote: q.impl, now: () => NOW });
    assert.equal(fake.calls.length, callsAfterLoad, `status ${status}`);
    t.mock.timers.tick(1);
    await getBrand("coca-cola", { fetch: fake.impl, quote: q.impl, now: () => NOW });
    assert.ok(fake.calls.length > callsAfterLoad, `status ${status}`);
  }
});

test("getBrand returns a copy, so a caller that changes the answer does not change the cached brand", async () => {
  const { impl } = fakeFetch(koRoutes());
  const q = fakeQuote(() => goodQuote);
  const first = await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  first.versions[0].tradable = false;
  first.tradable = false;
  const second = await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.equal(second.tradable, true);
  assert.equal(second.versions[0].tradable, true);
});

test("getBrand keeps a failed CoinGecko read for 10 seconds, so an outage sends no request for each load", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const down = fakeFetch(koRoutes({ "/rwas/coca-cola/market_chart": () => new Response("{}", { status: 503 }) }));
  const quote = fakeQuote(() => goodQuote).impl;
  for (let i = 0; i < 5; i++) await assert.rejects(getBrand("coca-cola", { fetch: down.impl, quote }), isAppError("UPSTREAM_ERROR"));
  assert.equal(down.calls.filter((url) => url.includes("/market_chart")).length, 1);
  assert.equal(down.calls.filter((url) => new URL(url).pathname.endsWith("/rwas/coca-cola")).length, 1);
  t.mock.timers.setTime(NOW + 10_001);
  const up = fakeFetch(koRoutes());
  assert.equal((await getBrand("coca-cola", { fetch: up.impl, quote })).id, "coca-cola");
  assert.equal(up.calls.filter((url) => url.includes("/market_chart")).length, 1);
});

test("getBrandMarket reads prices from CoinGecko and never asks Jupiter", async () => {
  const { impl } = fakeFetch(koRoutes());
  const brand = await getBrandMarket("coca-cola", { fetch: impl, now: () => NOW, loadRwaList: async () => knownList });
  assert.equal(brand.symbol, "KO");
  assert.equal(brand.price.usd !== null, true);
  assert.equal(brand.tradable, false);
  assert.deepEqual(
    brand.versions.map((v) => v.tradable),
    [false, false],
  );
});

test("getBrandMarket shares the CoinGecko cache with getBrand and returns new version objects", async () => {
  const { impl, calls } = fakeFetch(koRoutes());
  const q = fakeQuote(() => goodQuote);
  const first = await getBrandMarket("coca-cola", { fetch: impl, now: () => NOW, loadRwaList: async () => knownList });
  first.versions[0].tradable = true;
  const before = calls.length;
  const brand = await getBrand("coca-cola", { fetch: impl, quote: q.impl, now: () => NOW });
  assert.equal(calls.length, before);
  assert.equal(brand.versions[1].tradable, false);
  const again = await getBrandMarket("coca-cola", { fetch: impl, now: () => NOW, loadRwaList: async () => knownList });
  assert.equal(again.versions[0].tradable, false);
});

test("getBrandMarket rejects a bad id with INVALID_INPUT", async () => {
  await assert.rejects(getBrandMarket("Bad Id"), (e: unknown) => e instanceof AppError && e.code === "INVALID_INPUT");
});

const JUL_2025 = Date.UTC(2025, 6, 9);

function brandData(over: Partial<BrandData> = {}): BrandData {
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

test("brandAnswers gives the 24 hour, 7 day and 1 year changes", () => {
  assert.deepEqual(brandAnswers(brandData()).change, { day: 0.81, week: -3.47, year: { pct: 30.95, sinceTs: null } });
});

test("brandAnswers gives the change since the first chart point for a brand with less than a year of data", () => {
  const young = brandData({
    price: { usd: 10, change24hPct: null, change7dPct: null, change1yPct: null },
    ifBought: { fromTs: JUL_2025, fromUsd: 8, nowUsd: 10, sinceFirstPoint: true },
  });
  assert.deepEqual(brandAnswers(young).change, { day: null, week: null, year: { pct: 25, sinceTs: JUL_2025 } });
});

test("brandAnswers gives null for a change with no data or a value that is not finite", () => {
  const bare = brandData({ price: { usd: null, change24hPct: null, change7dPct: null, change1yPct: null }, ifBought: null });
  assert.deepEqual(brandAnswers(bare).change, { day: null, week: null, year: null });
  const broken = brandData({ price: { usd: 1, change24hPct: NaN, change7dPct: 1, change1yPct: Infinity }, ifBought: null });
  assert.deepEqual(brandAnswers(broken).change, { day: null, week: 1, year: null });
});

test("brandAnswers: $10 put in then is worth 10 times now over then", () => {
  const answers = brandAnswers(brandData({ ifBought: { fromTs: JUL_2025, fromUsd: 80, nowUsd: 92, sinceFirstPoint: false } }));
  assert.deepEqual(answers.ifBought, { stakeUsd: 10, valueUsd: 11.5, up: true, sinceTs: null });
});

test("brandAnswers: a chart that starts late gives the time of its first point", () => {
  const answers = brandAnswers(brandData({ ifBought: { fromTs: JUL_2025, fromUsd: 100, nowUsd: 90, sinceFirstPoint: true } }));
  assert.deepEqual(answers.ifBought, { stakeUsd: 10, valueUsd: 9, up: false, sinceTs: JUL_2025 });
});

test("brandAnswers: no chart, a zero start price and a broken price give no if-bought figure", () => {
  const cases: BrandData["ifBought"][] = [
    null,
    { fromTs: 1, fromUsd: 0, nowUsd: 5, sinceFirstPoint: false },
    { fromTs: 1, fromUsd: 5, nowUsd: NaN, sinceFirstPoint: false },
    { fromTs: 1, fromUsd: 5, nowUsd: -1, sinceFirstPoint: false },
  ];
  for (const ifBought of cases) assert.equal(brandAnswers(brandData({ ifBought })).ifBought, null, JSON.stringify(ifBought));
});

test("brandAnswers maps each liquidity level to 3 to 0 and gives the reserve only above level 0", () => {
  const easy = (level: BrandData["liquidity"]["level"]) => brandAnswers(brandData({ liquidity: { mint: "m", reserveUsd: 50000, level } })).easy;
  assert.deepEqual(easy("easy"), { level: 3, reserveUsd: 50000 });
  assert.deepEqual(easy("ok"), { level: 2, reserveUsd: 50000 });
  assert.deepEqual(easy("hard"), { level: 1, reserveUsd: 50000 });
  assert.deepEqual(easy("none"), { level: 0, reserveUsd: null });
});

test("brandAnswers puts a brand that no version can trade at level 0 whatever its pool", () => {
  const answers = brandAnswers(brandData({ tradable: false, liquidity: { mint: "m", reserveUsd: 106928, level: "easy" } }));
  assert.deepEqual(answers.easy, { level: 0, reserveUsd: null });
});

test("brandAnswers gives the holders, their change over 7 days, the perps volume and the open interest", () => {
  assert.deepEqual(brandAnswers(brandData()).people, { holders: 7278, holdersChange7d: -73, perpsVolume24hUsd: 2200000, perpsOpenInterestUsd: 9000000 });
});

test("brandAnswers: an open interest must be above 0", () => {
  const interest = (perpsOpenInterestUsd: number | null) => brandAnswers(brandData({ people: { holders: 1, holders7dAgo: 1, perpsVolume24hUsd: 1, perpsOpenInterestUsd } })).people.perpsOpenInterestUsd;
  assert.deepEqual([interest(5), interest(0), interest(-3), interest(null)], [5, null, null, null]);
});

test("brandAnswers counts the token versions and lists their issuers once, most liquid version first", () => {
  const version = (issuer: string, mint: string) => ({ coinId: mint, issuer, mint, decimals: 8, priceUsd: 1, reserveUsd: 1, volume24hUsd: 0, tradable: true });
  const versions = [version("xStocks", "a"), version("Ondo", "b"), version("xStocks", "c"), version("Backpack Securities", "d")];
  assert.deepEqual(brandAnswers(brandData({ versions })).versions, { count: 4, issuers: ["xStocks", "Ondo", "Backpack Securities"] });
  assert.deepEqual(brandAnswers(brandData()).versions, { count: 0, issuers: [] });
});

test("brandAnswers: the holder change needs a holder and a count 7 days back, and a perps volume must be above 0", () => {
  const people = (holders: number | null, holders7dAgo: number | null, perpsVolume24hUsd: number | null = null) =>
    brandAnswers(brandData({ people: { holders, holders7dAgo, perpsVolume24hUsd, perpsOpenInterestUsd: 5 } })).people;
  assert.deepEqual(people(120, 100), { holders: 120, holdersChange7d: 20, perpsVolume24hUsd: null, perpsOpenInterestUsd: 5 });
  assert.deepEqual(people(100, 100), { holders: 100, holdersChange7d: 0, perpsVolume24hUsd: null, perpsOpenInterestUsd: 5 });
  assert.deepEqual(people(1, null), { holders: 1, holdersChange7d: null, perpsVolume24hUsd: null, perpsOpenInterestUsd: 5 });
  assert.deepEqual(people(0, 4), { holders: 0, holdersChange7d: null, perpsVolume24hUsd: null, perpsOpenInterestUsd: 5 });
  assert.deepEqual(people(null, null, 0), { holders: null, holdersChange7d: null, perpsVolume24hUsd: null, perpsOpenInterestUsd: 5 });
  assert.deepEqual(people(NaN, 5, NaN), { holders: null, holdersChange7d: null, perpsVolume24hUsd: null, perpsOpenInterestUsd: 5 });
});

test("brandResponse adds the answers and the buy limits to the brand data and changes nothing else", () => {
  const brand = brandData();
  assert.deepEqual(brandResponse(brand), { ...brand, answers: brandAnswers(brand), order: { minUsd: 1, maxUsd: 10000 } });
});

test("brandResponse sends the buy limits that parseUsd checks for /api/best and /api/swap/order", () => {
  const { minUsd, maxUsd } = brandResponse(brandData()).order;
  assert.equal(parseUsd(String(minUsd)), BigInt(minUsd) * 1000000n);
  assert.equal(parseUsd(String(maxUsd)), BigInt(maxUsd) * 1000000n);
  assert.throws(() => parseUsd((minUsd - 0.01).toFixed(2)), isAppError("AMOUNT_TOO_SMALL"));
  assert.throws(() => parseUsd((maxUsd + 0.01).toFixed(2)), isAppError("INVALID_INPUT"));
});
