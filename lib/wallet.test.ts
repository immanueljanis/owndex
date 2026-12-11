import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cacheSize, clearCache } from "./cache.ts";
import { clearRateLimits } from "./rate-limit.ts";
import type { Fetch } from "./cg.ts";
import { loadMintIndex } from "./mint-index.ts";
import { getWallet } from "./wallet.ts";

function fixture(name: string): any {
  return JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8"));
}

const WALLET = "4gtnFprfzM2CRtRZeh8BuscNFTKvkvF4Cfzb1uneuAJs";
const OTHER_WALLET = "E9LBfA9FkqXnNF86WqN4fQJmDNUEevJruvGUJ1tPDA8E";
const KOX = "XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ";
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
  clearRateLimits();
});

after(() => {
  if (savedKey === undefined) delete process.env.COINGECKO_API_KEY;
  else process.env.COINGECKO_API_KEY = savedKey;
});

type Setup = { balances?: unknown; pnl?: unknown; balancesStatus?: number; pnlStatus?: number };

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
      body.tokens.push(...STOCK_ROWS);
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
  assert.equal(view.attribution, "Data by CoinGecko");
  assert.deepEqual(view.holdings.map((h) => h.mint), STOCK_MINTS);
  assert.ok(view.holdings.every((h) => index.has(h.mint)));
  assert.deepEqual(view.holdings[0], {
    mint: GOOGLX,
    rwaId: "alphabet-class-a",
    coinId: "alphabet-xstock",
    symbol: "GOOGLX",
    name: "Alphabet xStock",
    uiAmount: 2125.43375288,
    valueUsd: GOOGLX_VALUE,
    image: null,
    pnlUsd: Number("-209386.0903013076744647200000000000000010560625788"),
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
