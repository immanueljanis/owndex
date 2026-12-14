import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cacheSize, clearCache } from "./cache.ts";
import { PGlite } from "@electric-sql/pglite";
import { clearRateLimits } from "./rate-limit.ts";
import type { Fetch } from "./cg.ts";
import bs58 from "bs58";
import { AppError } from "./http.ts";
import { Keypair } from "@solana/web3.js";
import { clearMintIndex, loadMintIndex } from "./mint-index.ts";
import { createOrder, resetSwapState, type SwapDeps } from "./swap.ts";
import { brandName, getWallet as getWalletLive, sellOptions, tickerOf } from "./wallet.ts";

function fixture(name: string): any {
  return JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8"));
}

const WALLET = "4gtnFprfzM2CRtRZeh8BuscNFTKvkvF4Cfzb1uneuAJs";
const OTHER_WALLET = "E9LBfA9FkqXnNF86WqN4fQJmDNUEevJruvGUJ1tPDA8E";
const KOX = "XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const GOOGLX = "XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN";
const TSLAX = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const NVDAX = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";
const MSTRX = "XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ";
const STOCK_MINTS = [GOOGLX, TSLAX, NVDAX, MSTRX];
const STOCK_ROWS = [
  { id: "alphabet-xstock", symbol: "googlx", name: "Alphabet xStock", platforms: { solana: GOOGLX } },
  { id: "tesla-xstock", symbol: "tslax", name: "Tesla xStock", platforms: { solana: TSLAX } },
  { id: "nvidia-xstock", symbol: "nvdax", name: "NVIDIA xStock", platforms: { solana: NVDAX } },
  { id: "microstrategy-xstock", symbol: "mstrx", name: "MicroStrategy xStock", platforms: { solana: MSTRX } },
];
const GOOGLX_VALUE = 574366.166407388;
const SUM_OF_STOCK_VALUES = 574366.166407388 + 413949.728561111 + 311763.397483783 + 57571.1976541064;
const savedKey = process.env.COINGECKO_API_KEY;

beforeEach(() => {
  process.env.COINGECKO_API_KEY = "test-key-value";
  clearCache();
  clearMintIndex();
  clearRateLimits();
});

after(() => {
  if (savedKey === undefined) delete process.env.COINGECKO_API_KEY;
  else process.env.COINGECKO_API_KEY = savedKey;
});

type MintInfoRead = NonNullable<Parameters<typeof getWalletLive>[1]>["getMintInfo"];

function getWallet(address: string, deps: Parameters<typeof getWalletLive>[1] = {}) {
  return getWalletLive(address, { getMintInfo: async () => ({ decimals: 8, uiMultiplier: 1 }), ...deps });
}

type Setup = { balances?: unknown; pnl?: unknown; balancesStatus?: number; pnlStatus?: number; extraTokens?: unknown[] };

function fakeFetch(setup: Setup = {}) {
  const calls: string[] = [];
  const impl: Fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    const path = new URL(url).pathname.replace("/api/v3", "");
    if (path === "/rwas/list") return Response.json(fixture("rwas-list.json"));
    if (path === "/rwas/issuers/list") return Response.json(fixture("issuers-list.json"));
    if (path === "/rwas/issuers/xstocks-ecosystem") {
      const body = fixture("issuer-xstocks.json");
      body.tokens.push(...STOCK_ROWS, ...(setup.extraTokens ?? []));
      return Response.json(body);
    }
    if (path.startsWith("/rwas/issuers/")) return Response.json({ id: path, name: path, tokens: [] });
    if (/^\/onchain\/wallets\/[^/]+\/balances$/.test(path)) {
      if (setup.balancesStatus) return new Response("{}", { status: setup.balancesStatus });
      return Response.json(setup.balances ?? fixture("wallet-balances.json"));
    }
    if (/^\/onchain\/wallets\/[^/]+\/pnl$/.test(path)) {
      if (setup.pnlStatus) return new Response("{}", { status: setup.pnlStatus });
      return Response.json(setup.pnl ?? fixture("wallet-pnl.json"));
    }
    return Response.json({ error: "not found" }, { status: 404 });
  };
  return { impl, calls };
}

function balancesWith(change: (rows: any[]) => any[]) {
  const body = fixture("wallet-balances.json");
  body.data.attributes.balances = change(body.data.attributes.balances);
  return body;
}

function koxRow(fields: Record<string, unknown>) {
  return {
    network: "solana",
    address: KOX,
    token_type: "spl",
    name: "Coca-Cola xStock",
    symbol: "KOx",
    decimals: 8,
    coingecko_coin_id: "coca-cola-xstock",
    balance_raw: "500000000",
    balance: "5.0",
    price_usd: "70.0",
    value_usd: "350.0",
    ...fields,
  };
}

test("getWallet keeps stock tokens from the mint index", async () => {
  const { impl } = fakeFetch();
  const view = await getWallet(WALLET, { fetch: impl });
  const index = await loadMintIndex({ fetch: impl });
  assert.equal(view.address, WALLET);
  assert.equal(view.attribution, "Data by CoinGecko API");
  assert.deepEqual(view.holdings.map((h) => h.mint), STOCK_MINTS);
  assert.ok(view.holdings.every((h) => index.has(h.mint)));
  assert.deepEqual(view.holdings[0], {
    mint: GOOGLX,
    rwaId: "alphabet-class-a",
    coinId: "alphabet-xstock",
    symbol: "GOOGLX",
    name: "Alphabet xStock",
    brand: "Alphabet",
    ticker: "GOOGL",
    uiAmount: 2125.43375288,
    rawAmount: "212543375288",
    decimals: 8,
    shares: 2125.43375288,
    valueUsd: GOOGLX_VALUE,
    pnlUsd: Number("-209386.0903013076744647200000000000000010560625788"),
    sellOptions: sellOptions({ valueUsd: GOOGLX_VALUE, shares: 2125.43375288 }),
  });
});

test("getWallet reads the pnl of a holding and keeps null when the pnl is unknown", async () => {
  const view = await getWallet(WALLET, { fetch: fakeFetch().impl });
  const byMint = new Map(view.holdings.map((h) => [h.mint, h]));
  assert.equal(byMint.get(TSLAX)?.pnlUsd, null);
  assert.equal(byMint.get(NVDAX)?.pnlUsd, null);
  assert.equal(typeof byMint.get(GOOGLX)?.pnlUsd, "number");
});

test("getWallet sums totalUsd from holding values", async () => {
  const view = await getWallet(WALLET, { fetch: fakeFetch().impl });
  assert.ok(Math.abs(view.totalUsd - SUM_OF_STOCK_VALUES) < 1e-6);
});

test("getWallet leaves an unpriced holding out of totalUsd", async () => {
  const balances = balancesWith((rows) => [...rows, koxRow({ price_usd: null, value_usd: null })]);
  const view = await getWallet(WALLET, { fetch: fakeFetch({ balances }).impl });
  const kox = view.holdings.find((h) => h.mint === KOX);
  assert.equal(kox?.valueUsd, null);
  assert.equal(kox?.uiAmount, 5);
  assert.equal(kox?.rwaId, "coca-cola");
  assert.equal(view.holdings.at(-1)?.mint, KOX);
  assert.ok(Math.abs(view.totalUsd - SUM_OF_STOCK_VALUES) < 1e-6);
});

test("getWallet reads the USDC balance by mint, not by symbol", async () => {
  const view = await getWallet(WALLET, { fetch: fakeFetch().impl });
  assert.equal(view.usdc, 850.061472);
});

test("getWallet returns an empty list for a wallet with no stocks", async () => {
  const balances = balancesWith((rows) => rows.filter((r) => !STOCK_MINTS.includes(r.address)));
  const view = await getWallet(WALLET, { fetch: fakeFetch({ balances }).impl });
  assert.deepEqual(view.holdings, []);
  assert.equal(view.totalUsd, 0);
  assert.equal(view.usdc, 850.061472);
});

test("getWallet returns zero for a wallet with no balances at all", async () => {
  const balances = balancesWith(() => []);
  const view = await getWallet(OTHER_WALLET, { fetch: fakeFetch({ balances }).impl });
  assert.deepEqual(view.holdings, []);
  assert.equal(view.totalUsd, 0);
  assert.equal(view.usdc, 0);
});

test("getWallet ignores a stock row with a zero balance", async () => {
  const balances = balancesWith((rows) => [...rows, koxRow({ balance: "0.0", value_usd: "0.0" })]);
  const view = await getWallet(WALLET, { fetch: fakeFetch({ balances }).impl });
  assert.equal(view.holdings.some((h) => h.mint === KOX), false);
});

test("getWallet keeps holdings when pnl fails", async () => {
  const view = await getWallet(WALLET, { fetch: fakeFetch({ pnlStatus: 500 }).impl });
  assert.deepEqual(view.holdings.map((h) => h.mint), STOCK_MINTS);
  assert.ok(view.holdings.every((h) => h.pnlUsd === null));
  assert.ok(Math.abs(view.totalUsd - SUM_OF_STOCK_VALUES) < 1e-6);
});

test("getWallet keeps holdings when the pnl body has no token list", async () => {
  const view = await getWallet(WALLET, { fetch: fakeFetch({ pnl: { data: {} } }).impl });
  assert.equal(view.holdings.length, 4);
  assert.ok(view.holdings.every((h) => h.pnlUsd === null));
});

test("getWallet fails with UPSTREAM_ERROR when balances fail", async () => {
  await assert.rejects(getWallet(WALLET, { fetch: fakeFetch({ balancesStatus: 500 }).impl }), { code: "UPSTREAM_ERROR" });
});

test("getWallet fails with UPSTREAM_ERROR when the balances body has no balance list", async () => {
  await assert.rejects(getWallet(WALLET, { fetch: fakeFetch({ balances: { data: {} } }).impl }), { code: "UPSTREAM_ERROR" });
});

test("getWallet rejects a bad address before any cache or upstream call", async () => {
  const { impl, calls } = fakeFetch();
  for (const bad of ["abc", "", "0".repeat(40), "1".repeat(44), `${WALLET}/../x`]) {
    await assert.rejects(getWallet(bad, { fetch: impl }), { code: "INVALID_INPUT" });
  }
  assert.deepEqual(calls, []);
  assert.equal(cacheSize(), 0);
});

test("getWallet asks for the solana balances and the first 300 pnl rows", async () => {
  const { impl, calls } = fakeFetch();
  await getWallet(WALLET, { fetch: impl });
  assert.ok(calls.includes(`https://pro-api.coingecko.com/api/v3/onchain/wallets/${WALLET}/balances?networks=solana`));
  assert.ok(calls.includes(`https://pro-api.coingecko.com/api/v3/onchain/wallets/${WALLET}/pnl?networks=solana&per_page=300`));
});

test("getWallet answers a repeat call from the 30 second cache", async () => {
  const { impl, calls } = fakeFetch();
  const first = await getWallet(WALLET, { fetch: impl });
  const count = calls.length;
  const second = await getWallet(WALLET, { fetch: impl });
  assert.equal(calls.length, count);
  assert.deepEqual(second, first);
});

test("getWallet does not cache a failed load", async () => {
  const failing = fakeFetch({ balancesStatus: 500 });
  await assert.rejects(getWallet(WALLET, { fetch: failing.impl }), { code: "UPSTREAM_ERROR" });
  const view = await getWallet(WALLET, { fetch: fakeFetch().impl });
  assert.equal(view.holdings.length, 4);
});

test("getWallet gives the raw amount that a sell of the whole position sends, and its decimals", async () => {
  const view = await getWallet(WALLET, { fetch: fakeFetch().impl });
  assert.deepEqual(view.holdings.map((h) => h.rawAmount), ["212543375288", "120455199038", "249435152461", "89896276079"]);
  for (const h of view.holdings) {
    assert.equal(h.decimals, 8);
    assert.match(h.rawAmount, /^\d+$/);
    assert.equal(Number(h.rawAmount) / 10 ** h.decimals, h.uiAmount);
  }
});

test("getWallet drops a stock row whose raw amount is missing or not a whole number", async () => {
  for (const bad of [undefined, null, "", "12.5", "-5", "1e8", "0x10", " 5", "5 ", 500000000, "abc", "0", "007", "18446744073709551616", "99999999999999999999"]) {
    const balances = balancesWith((rows) => [...rows, koxRow({ balance_raw: bad })]);
    const view = await getWallet(WALLET, { fetch: fakeFetch({ balances }).impl });
    assert.equal(view.holdings.some((h) => h.mint === KOX), false, String(bad));
    assert.equal(view.holdings.length, 4);
  }
});

test("getWallet drops a stock row whose decimals are missing or not a whole number from 0 to 255", async () => {
  for (const bad of [undefined, null, "", "x", 8.5, -1, 256]) {
    const balances = balancesWith((rows) => [...rows, koxRow({ decimals: bad })]);
    const view = await getWallet(WALLET, { fetch: fakeFetch({ balances }).impl });
    assert.equal(view.holdings.some((h) => h.mint === KOX), false, String(bad));
  }
});

test("getWallet reads the USDC balance from a row that has no raw amount", async () => {
  const balances = balancesWith((rows) => rows.map((r) => (r.address === USDC_MINT ? { ...r, balance_raw: undefined } : r)));
  const view = await getWallet(WALLET, { fetch: fakeFetch({ balances }).impl });
  assert.equal(view.usdc, 850.061472);
});

function near(actual: number | null, expected: number): void {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${actual} is not near ${expected}`);
}

test("getWallet gives shares as the raw amount over 10 to the decimals of the mint, times the scaled UI multiplier", async () => {
  const reads: string[] = [];
  const getMintInfo: MintInfoRead = async (mint) => {
    reads.push(mint);
    return { decimals: 8, uiMultiplier: 1.0226 };
  };
  const view = await getWallet(WALLET, { fetch: fakeFetch().impl, getMintInfo });
  assert.deepEqual([...reads].sort(), [...STOCK_MINTS].sort());
  const byMint = new Map(view.holdings.map((h) => [h.mint, h]));
  near(byMint.get(GOOGLX)?.shares ?? null, 2173.468555695088);
  near(byMint.get(TSLAX)?.shares ?? null, 1231.774865362588);
  assert.equal(view.holdings.length, 4);
});

test("getWallet takes shares from the raw amount, not from the float balance of CoinGecko", async () => {
  const balances = balancesWith((rows) => [...rows, koxRow({ balance_raw: "500000000", balance: "5.0000001" })]);
  const getMintInfo: MintInfoRead = async () => ({ decimals: 8, uiMultiplier: 1.5 });
  const view = await getWallet(WALLET, { fetch: fakeFetch({ balances }).impl, getMintInfo });
  const kox = view.holdings.find((h) => h.mint === KOX);
  assert.equal(kox?.uiAmount, 5.0000001);
  assert.equal(kox?.shares, 7.5);
});

test("getWallet logs and gives null shares when the decimals of the mint differ from the decimals of CoinGecko", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const getMintInfo: MintInfoRead = async (mint) => (mint === TSLAX ? { decimals: 6, uiMultiplier: 1 } : { decimals: 8, uiMultiplier: 1 });
  const view = await getWallet(WALLET, { fetch: fakeFetch().impl, getMintInfo });
  const byMint = new Map(view.holdings.map((h) => [h.mint, h]));
  assert.equal(byMint.get(TSLAX)?.shares, null);
  assert.equal(byMint.get(TSLAX)?.decimals, 8);
  assert.equal(byMint.get(TSLAX)?.rawAmount, "120455199038");
  near(byMint.get(GOOGLX)?.shares ?? null, 2125.43375288);
  assert.equal(view.holdings.length, 4);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["wallet: mint decimals differ from CoinGecko, shares unknown"]]);
});

test("getWallet gives null shares for a mint whose read fails and keeps the holding", async () => {
  const getMintInfo: MintInfoRead = async (mint) => {
    if (mint === TSLAX) throw new AppError("UPSTREAM_ERROR", "Solana RPC request failed");
    return { decimals: 8, uiMultiplier: 1.0226 };
  };
  const view = await getWallet(WALLET, { fetch: fakeFetch().impl, getMintInfo });
  const byMint = new Map(view.holdings.map((h) => [h.mint, h]));
  assert.equal(byMint.get(TSLAX)?.shares, null);
  assert.equal(byMint.get(TSLAX)?.rawAmount, "120455199038");
  assert.equal(byMint.get(GOOGLX)?.shares, 2125.43375288 * 1.0226);
  assert.equal(view.holdings.length, 4);
});

test("getWallet gives null shares for every holding when no mint read works", async () => {
  const getMintInfo: MintInfoRead = async () => {
    throw new AppError("UPSTREAM_ERROR", "Solana RPC request failed");
  };
  const view = await getWallet(WALLET, { fetch: fakeFetch().impl, getMintInfo });
  assert.equal(view.holdings.length, 4);
  assert.ok(view.holdings.every((h) => h.shares === null));
});

test("getWallet reads no mint for a wallet with no stocks", async () => {
  const balances = balancesWith((rows) => rows.filter((r) => !STOCK_MINTS.includes(r.address)));
  const reads: string[] = [];
  const getMintInfo: MintInfoRead = async (mint) => {
    reads.push(mint);
    return { decimals: 8, uiMultiplier: 1 };
  };
  await getWallet(WALLET, { fetch: fakeFetch({ balances }).impl, getMintInfo });
  assert.deepEqual(reads, []);
});

/**
 * `count` more stock mints for a wallet: their token rows for the mint index and their balance rows.
 */
function manyStocks(count: number) {
  const mints = Array.from({ length: count }, (_, i) => bs58.encode(new Uint8Array(32).fill(i + 1)));
  const extraTokens = mints.map((mint, i) => ({ id: `extra-${i}-xstock`, symbol: `ex${i}`, name: `Extra ${i} xStock`, platforms: { solana: mint } }));
  const balances = balancesWith((rows) => [
    ...rows,
    ...mints.map((mint, i) => koxRow({ address: mint, symbol: `EX${i}`, coingecko_coin_id: `extra-${i}-xstock` })),
  ]);
  return { mints, extraTokens, balances };
}

test("getWallet reads at most 4 mints at once", async () => {
  const { extraTokens, balances } = manyStocks(12);
  let running = 0;
  let peak = 0;
  const getMintInfo: MintInfoRead = async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    return { decimals: 8, uiMultiplier: 1 };
  };
  const view = await getWallet(WALLET, { fetch: fakeFetch({ extraTokens, balances }).impl, getMintInfo });
  assert.equal(view.holdings.length, 16);
  assert.equal(peak, 4);
});

test("getWallet logs one fixed line for each mint read that fails, without the mint or any upstream text", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const getMintInfo: MintInfoRead = async (mint) => {
    if (mint === TSLAX || mint === NVDAX) throw new AppError("UPSTREAM_ERROR", "Solana RPC SECRET-UPSTREAM failed");
    return { decimals: 8, uiMultiplier: 1 };
  };
  const view = await getWallet(WALLET, { fetch: fakeFetch().impl, getMintInfo });
  assert.equal(view.holdings.filter((h) => h.shares === null).length, 2);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["wallet: mint read failed, shares unknown"], ["wallet: mint read failed, shares unknown"]]);
  assert.doesNotMatch(JSON.stringify(log.mock.calls.map((c) => c.arguments)), /SECRET|Xs[A-Za-z0-9]{20}/);
});

test("getWallet logs nothing when every mint read works", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  await getWallet(WALLET, { fetch: fakeFetch().impl });
  assert.equal(log.mock.callCount(), 0);
});

test("getWallet logs one line with the count of stock rows that it drops for a bad raw amount or bad decimals", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const { mints, extraTokens, balances } = manyStocks(3);
  const dropped = balancesWith(() => [
    ...balances.data.attributes.balances,
    koxRow({ balance_raw: "0" }),
    koxRow({ decimals: 300 }),
    { ...koxRow({}), address: USDC_MINT, balance_raw: undefined },
    koxRow({ address: "11111111111111111111111111111111", balance_raw: "x" }),
    koxRow({ balance_raw: "5", balance: "0" }),
  ]);
  const view = await getWallet(WALLET, { fetch: fakeFetch({ balances: dropped, extraTokens }).impl });
  assert.equal(view.holdings.length, 4 + mints.length);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["wallet: dropped 2 stock balance rows with a bad raw amount or decimals"]]);
});

test("getWallet logs nothing about dropped rows when every stock row is whole", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  await getWallet(WALLET, { fetch: fakeFetch().impl });
  assert.equal(log.mock.callCount(), 0);
});

test("the raw amount of a holding passes the sell amount rule of a swap order, and a row that the wallet drops fails it", async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const { mints, extraTokens, balances } = manyStocks(2);
  const edge = balancesWith(() =>
    balances.data.attributes.balances.map((row: any) => {
      if (row.address === mints[0]) return { ...row, balance_raw: "1", balance: "0.00000001" };
      if (row.address === mints[1]) return { ...row, balance_raw: "18446744073709551615", balance: "184467440737.09551615" };
      return row;
    }),
  );
  const view = await getWallet(WALLET, { fetch: fakeFetch({ balances: edge, extraTokens }).impl });
  assert.equal(view.holdings.length, 6);
  const seen: bigint[] = [];
  const deps = {
    isStockMint: async () => true,
    getOrder: async (p: { amount: bigint }) => {
      seen.push(p.amount);
      throw new AppError("NO_ROUTE", "stop after the amount check");
    },
    feePayer: Keypair.generate(),
    dailyCap: 1000,
    globalDailyCap: 1000,
    maxOpenOrders: Number.POSITIVE_INFINITY,
    now: () => Date.now(),
    startedAt: 0,
    db,
  } as unknown as SwapDeps;
  resetSwapState();
  for (const holding of view.holdings) {
    await assert.rejects(createOrder({ wallet: OTHER_WALLET, side: "sell", mint: holding.mint, amount: holding.rawAmount }, deps), { code: "NO_ROUTE" }, holding.rawAmount);
  }
  assert.deepEqual(seen, view.holdings.map((h) => BigInt(h.rawAmount)));
  const refused = ["0", "007", "18446744073709551616", "1.5", "-1", "1e3"];
  for (const raw of refused) {
    const rows = balancesWith((all) => [...all, koxRow({ balance_raw: raw })]);
    const dropped = await getWallet(WALLET, { fetch: fakeFetch({ balances: rows }).impl });
    assert.equal(dropped.holdings.some((h) => h.mint === KOX), false, raw);
    await assert.rejects(createOrder({ wallet: OTHER_WALLET, side: "sell", mint: KOX, amount: raw }, deps), { code: "INVALID_INPUT" }, raw);
    clearCache();
    clearMintIndex();
  }
  assert.equal(seen.length, view.holdings.length);
  resetSwapState();
});

test("brandName and tickerOf drop the issuer words", () => {
  assert.equal(brandName("3M xStock"), "3M");
  assert.equal(brandName("Starbucks (Ondo Tokenized Stock)"), "Starbucks");
  assert.equal(brandName("Coca-Cola"), "Coca-Cola");
  assert.equal(tickerOf("TSLAX", "Tesla xStock"), "TSLA");
  assert.equal(tickerOf("TSLAx", "Tesla xStock"), "TSLA");
  assert.equal(tickerOf("NFLXX", "Netflix xStock"), "NFLX");
  assert.equal(tickerOf("SBUXON", "Starbucks (Ondo Tokenized Stock)"), "SBUX");
  assert.equal(tickerOf("ko", "Coca-Cola"), "KO");
  assert.equal(tickerOf("X", "X xStock"), "X");
});

test("getWallet names the brand and the ticker of each holding without the issuer words", async () => {
  const balances = balancesWith((rows) => [...rows, koxRow({})]);
  const view = await getWallet(WALLET, { fetch: fakeFetch({ balances }).impl });
  assert.deepEqual(
    view.holdings.map((h) => [h.name, h.brand, h.ticker]),
    [
      ["Alphabet xStock", "Alphabet", "GOOGL"],
      ["Tesla xStock", "Tesla", "TSLA"],
      ["NVIDIA xStock", "NVIDIA", "NVDA"],
      ["MicroStrategy xStock", "MicroStrategy", "MSTR"],
      ["Coca-Cola xStock", "Coca-Cola", "KO"],
    ],
  );
});

test("sellOptions: a quarter, a half and all of a holding are that part of its value and shares", () => {
  assert.deepEqual(sellOptions({ valueUsd: 8, shares: 0.08 }), [
    { fraction: 0.25, valueUsd: 2, shares: 0.02, tooSmall: false },
    { fraction: 0.5, valueUsd: 4, shares: 0.04, tooSmall: false },
    { fraction: 1, valueUsd: 8, shares: 0.08, tooSmall: false },
  ]);
});

test("sellOptions: a part under $1 is too small, and selling all of it never is", () => {
  assert.deepEqual(sellOptions({ valueUsd: 3, shares: 1 }).map((o) => o.tooSmall), [true, false, false]);
  assert.deepEqual(sellOptions({ valueUsd: 0.5, shares: 1 }).map((o) => o.tooSmall), [true, true, false]);
});

test("sellOptions: a holding with no price or no share count gives nulls, never NaN", () => {
  assert.deepEqual(sellOptions({ valueUsd: null, shares: null }), [
    { fraction: 0.25, valueUsd: null, shares: null, tooSmall: false },
    { fraction: 0.5, valueUsd: null, shares: null, tooSmall: false },
    { fraction: 1, valueUsd: null, shares: null, tooSmall: false },
  ]);
});

test("getWallet gives each holding its sell options from its value and shares", async () => {
  const view = await getWallet(WALLET, { fetch: fakeFetch().impl });
  for (const h of view.holdings) assert.deepEqual(h.sellOptions, sellOptions(h), h.mint);
});
