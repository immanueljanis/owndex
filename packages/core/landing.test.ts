import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clearCache } from "./cache.ts";
import { brandAnswers, getBrandMarket } from "./brand.ts";
import { loadLanding } from "./landing.ts";
import { clearRateLimits, rateWindows } from "./rate-limit.ts";
import { loadRwaList } from "./rwa.ts";
import { GET as landing } from "../../apps/api/routes/landing.ts";
import { BRAND } from "./landing-brands.ts";

const savedKey = process.env.COINGECKO_API_KEY;
const realFetch = globalThis.fetch;
let hosts: string[] = [];
let paths: string[] = [];

function fixture(name: string): string {
  return readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");
}

/** Answers the CoinGecko calls for Coca-Cola from fixtures and 404 for every other brand. Records each host. */
function coingecko(input: Parameters<typeof fetch>[0]): Response {
  const url = new URL(String(input));
  hosts.push(url.hostname);
  paths.push(url.pathname);
  const path = url.pathname.replace("/api/v3", "");
  if (path === "/rwas/coca-cola") return new Response(fixture("rwa-coca-cola.json"));
  if (path === "/rwas/coca-cola/market_chart") return new Response(fixture("chart-coca-cola.json"));
  if (path.startsWith("/onchain/networks/solana/tokens/multi/")) return new Response(fixture("sol-tokens-coca-cola.json"));
  if (path.endsWith("/holders_chart")) return new Response(fixture("holders-kox.json"));
  return Response.json({ error: "not found" }, { status: 404 });
}

function from(ip: string, extra: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/landing", { headers: { "x-forwarded-for": ip, ...extra } });
}

beforeEach(async () => {
  process.env.COINGECKO_API_KEY = "test-key-value";
  clearCache();
  clearRateLimits();
  hosts = [];
  paths = [];
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => coingecko(input)) as typeof fetch;
  await loadRwaList({ fetch: async () => Response.json(JSON.parse(fixture("rwas-list.json"))) });
});

after(() => {
  globalThis.fetch = realFetch;
  if (savedKey === undefined) delete process.env.COINGECKO_API_KEY;
  else process.env.COINGECKO_API_KEY = savedKey;
});

test("landing returns a card for every landing brand from CoinGecko only, with no Jupiter call", async () => {
  const res = await landing(from("203.0.113.20"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.equal(body.attribution, "Data by CoinGecko API");
  assert.deepEqual(Object.keys(body.cards).sort(), ["aapl", "googl", "ko", "mcd", "meta", "nflx", "nke", "nvda", "sbux", "spot", "tsla"]);
  assert.equal(body.cards.ko.id, "coca-cola");
  assert.ok(body.cards.ko.price > 0);
  assert.deepEqual(Object.keys(body.cards.ko.answers).sort(), ["change", "ifBought", "people"]);
  assert.equal(body.cards.ko.answers.change.day, body.cards.ko.change24hPct);
  assert.equal(body.cards.aapl, null);
  assert.ok(hosts.length > 0);
  assert.ok(hosts.every((host) => host === "pro-api.coingecko.com"), hosts.join(","));
});

test("a landing card carries the change, past stake and people figures of the brand page, and no ease figure", async () => {
  const body = await (await landing(from("203.0.113.21"))).json();
  const { change, ifBought, people } = brandAnswers(await getBrandMarket("coca-cola"));
  assert.deepEqual(body.cards.ko.answers, { change, ifBought, people });
  assert.equal("easy" in body.cards.ko.answers, false);
});

test("landing keeps a full set of cards for five minutes and makes no CoinGecko call in that time", async () => {
  const brands = Object.keys(BRAND).length;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(String(input));
    const asCocaCola = url.pathname.replace(/\/rwas\/[a-z0-9-]+/, "/rwas/coca-cola");
    return coingecko(new URL(asCocaCola + url.search, url));
  }) as typeof fetch;
  clearCache();
  await loadRwaList({ fetch: async () => Response.json(Object.values(BRAND).map((id) => ({ id, symbol: id, name: id, asset_type: "stock" }))) });
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    const first = await (await landing(from("203.0.113.25"))).json();
    assert.equal(Object.values(first.cards).filter(Boolean).length, brands);
    const calls = hosts.length;
    assert.ok(calls > 0);
    now += 270000;
    const again = await landing(from("203.0.113.25"));
    assert.equal(again.status, 200);
    assert.deepEqual(await again.json(), first);
    assert.equal(hosts.length, calls);
    now += 60000;
    await landing(from("203.0.113.25"));
    assert.ok(hosts.length > calls);
  } finally {
    Date.now = realNow;
  }
});

test("landing reads a missing card again after 30 seconds and leaves the cards it has for five minutes", async () => {
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    const first = await (await landing(from("203.0.113.26"))).json();
    assert.ok(first.cards.ko);
    assert.equal(first.cards.aapl, null);
    const calls = paths.length;
    now += 29000;
    await landing(from("203.0.113.26"));
    assert.equal(paths.length, calls);
    now += 2000;
    clearRateLimits();
    await landing(from("203.0.113.26"));
    const later = paths.slice(calls);
    assert.ok(later.length > 0);
    assert.ok(later.some((path) => path.includes("/rwas/apple")), later.join(","));
    assert.ok(later.every((path) => !path.includes("coca-cola")), later.join(","));
    now += 30000;
    clearRateLimits();
    await landing(from("203.0.113.26"));
    assert.ok(paths.slice(calls).every((path) => !path.includes("coca-cola")), paths.slice(calls).join(","));
  } finally {
    Date.now = realNow;
  }
});

test("landing gives null for a brand that is too slow and still gives the other cards", async () => {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    if (String(input).includes("/rwas/coca-cola/market_chart")) return new Promise<Response>(() => {});
    const url = new URL(String(input));
    const asCocaCola = url.pathname.replace(/\/rwas\/(?!coca-cola)[a-z0-9-]+/, "/rwas/coca-cola");
    return coingecko(new URL(asCocaCola + url.search, url));
  }) as typeof fetch;
  clearCache();
  await loadRwaList({ fetch: async () => Response.json(Object.values(BRAND).map((id) => ({ id, symbol: id, name: id, asset_type: "stock" }))) });
  const started = performance.now();
  const live = await loadLanding(50);
  assert.ok(performance.now() - started < 2000);
  assert.equal(live.ko, null);
  assert.ok(live.aapl);
});

test("landing spends no unit of the shared upstream limit", async () => {
  for (let i = 0; i < 31; i++) assert.equal((await landing(from("203.0.113.21"))).status, 200);
  assert.equal(await rateWindows().take("upstream:203.0.113.21", 30, 60000, Date.now()), true);
  assert.equal(await rateWindows().take("upstream-day:203.0.113.21", 1000, 86400000, Date.now()), true);
});

test("landing answers 429 over its own limit of 120 a minute and spares another address", async () => {
  for (let i = 0; i < 120; i++) assert.equal((await landing(from("203.0.113.22"))).status, 200);
  const limited = await landing(from("203.0.113.22"));
  assert.equal(limited.status, 429);
  assert.equal((await limited.json()).error.code, "RATE_LIMITED");
  assert.equal((await landing(from("203.0.113.23"))).status, 200);
});

test("landing refuses a cross-site request before any CoinGecko call", async () => {
  const res = await landing(from("203.0.113.24", { "sec-fetch-site": "cross-site" }));
  assert.equal(res.status, 403);
  assert.deepEqual(hosts, []);
});
