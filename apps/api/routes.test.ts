import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { brandAnswers } from "@owndex/core/brand.ts";
import { clearCache } from "@owndex/core/cache.ts";
import { DAY_MS } from "@owndex/core/parse.ts";
import { clearRateLimits, rateWindows } from "@owndex/core/rate-limit.ts";
import { loadRwaList } from "@owndex/core/rwa.ts";
import { POST as ask } from "./routes/ask.ts";
import { GET as best } from "./routes/best.ts";
import { GET as brand } from "./routes/brand.ts";
import { GET as market } from "./routes/market.ts";
import { POST as detect } from "./routes/detect.ts";
import { GET as news } from "./routes/news.ts";
import { GET as search } from "./routes/search.ts";
import { POST as swapExecute } from "./routes/swap-execute.ts";
import { POST as swapOrder } from "./routes/swap-order.ts";
import { GET as wallet } from "./routes/wallet.ts";

const UPSTREAM_LIMIT = 30;
const rwaList = JSON.parse(readFileSync(new URL("../../packages/core/__fixtures__/rwas-list.json", import.meta.url), "utf8"));
const saved = { COINGECKO_API_KEY: process.env.COINGECKO_API_KEY, APP_ORIGIN: process.env.APP_ORIGIN };
const realFetch = globalThis.fetch;
let networkCalls = 0;

beforeEach(async () => {
  process.env.COINGECKO_API_KEY = "test-key-value";
  delete process.env.APP_ORIGIN;
  clearCache();
  clearRateLimits();
  networkCalls = 0;
  globalThis.fetch = (async () => {
    networkCalls++;
    throw new Error("a route test must not reach the network");
  }) as typeof fetch;
  await loadRwaList({ fetch: async () => Response.json(rwaList) });
});

after(() => {
  globalThis.fetch = realFetch;
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  clearCache();
  clearRateLimits();
});

/**
 * One public route. `call` sends a request that the route refuses as bad input after its guards, so no upstream call can happen.
 * `ownLimit` is the per-minute limit of the route itself (the hour for a swap order), or null for a route whose only limit is the shared one. `upstream` is true for a route that can reach
 * CoinGecko or Jupiter and so spends the shared per-address upstream limit as well. `expected` is the status of a call inside its limits.
 */
type RouteCase = {
  name: string;
  ownLimit: number | null;
  upstream: boolean;
  expected: number;
  call(headers: Record<string, string>): Promise<Response>;
};

function paramsOf<T extends Record<string, string>>(params: T) {
  return { params: Promise.resolve(params) };
}

function get(path: string, headers: Record<string, string>): Request {
  return new Request(`http://localhost${path}`, { headers });
}

function post(path: string, headers: Record<string, string>): Request {
  return new Request(`http://localhost${path}`, { method: "POST", headers, body: "{}" });
}

const ROUTES: RouteCase[] = [
  { name: "search", ownLimit: 120, upstream: false, expected: 400, call: (h) => search(get("/api/search?q=", h)) },
  { name: "brand", ownLimit: null, upstream: true, expected: 400, call: (h) => brand(get("/api/brand/BAD", h), paramsOf({ id: "BAD" })) },
  { name: "market", ownLimit: null, upstream: true, expected: 400, call: (h) => market(get("/api/market/BAD", h), paramsOf({ id: "BAD" })) },
  { name: "best", ownLimit: null, upstream: true, expected: 400, call: (h) => best(get("/api/best/BAD?usd=5", h), paramsOf({ id: "BAD" })) },
  { name: "wallet", ownLimit: 30, upstream: true, expected: 400, call: (h) => wallet(get("/api/wallet/abc", h), paramsOf({ address: "abc" })) },
  { name: "detect", ownLimit: 60, upstream: false, expected: 400, call: (h) => detect(post("/api/detect", h)) },
  { name: "ask", ownLimit: 20, upstream: true, expected: 400, call: (h) => ask(post("/api/ask", h)) },
  { name: "news", ownLimit: 30, upstream: true, expected: 404, call: (h) => news(get("/api/news/no-such-brand", h), paramsOf({ id: "no-such-brand" })) },
  { name: "swap order", ownLimit: 20, upstream: false, expected: 400, call: (h) => swapOrder(post("/api/swap/order", h)) },
  { name: "swap execute", ownLimit: 120, upstream: false, expected: 400, call: (h) => swapExecute(post("/api/swap/execute", h)) },
];

const UPSTREAM_ROUTES = ROUTES.filter((route) => route.upstream);
const SWAP_ROUTES = ROUTES.filter((route) => route.name.startsWith("swap"));

function effectiveLimit(route: RouteCase): number {
  return Math.min(route.ownLimit ?? Infinity, route.upstream ? UPSTREAM_LIMIT : Infinity);
}

function from(ip: string, extra: Record<string, string> = {}): Record<string, string> {
  return { "x-forwarded-for": ip, ...extra };
}

async function codeOf(res: Response): Promise<string> {
  return (await res.json()).error.code;
}

for (const route of ROUTES) {
  test(`${route.name} refuses a cross-site request with 403 FORBIDDEN and no-store`, async () => {
    const res = await route.call(from("203.0.113.1", { "sec-fetch-site": "cross-site" }));
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(await codeOf(res), "FORBIDDEN");
    assert.equal(networkCalls, 0);
  });

  test(`${route.name} answers 429 RATE_LIMITED over its per-address limit, with no-store, and spares another address`, async () => {
    const limit = effectiveLimit(route);
    const statuses: number[] = [];
    for (let i = 0; i < limit; i++) statuses.push((await route.call(from("203.0.113.2"))).status);
    assert.deepEqual(statuses, Array(limit).fill(route.expected));
    const limited = await route.call(from("203.0.113.2"));
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("cache-control"), "no-store");
    assert.equal(await codeOf(limited), "RATE_LIMITED");
    assert.equal((await route.call(from("203.0.113.3"))).status, route.expected);
    assert.equal(networkCalls, 0);
  });

  test(`${route.name} sends Cache-Control: no-store on an error answer`, async () => {
    const res = await route.call(from("203.0.113.4"));
    assert.equal(res.status, route.expected);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(networkCalls, 0);
  });
}

test("the routes that can reach CoinGecko or Jupiter share one limit of 30 calls a minute per address", async () => {
  for (let i = 0; i < UPSTREAM_LIMIT; i++) {
    const route = UPSTREAM_ROUTES[i % UPSTREAM_ROUTES.length];
    assert.equal((await route.call(from("203.0.113.5"))).status, route.expected, route.name);
  }
  for (const route of UPSTREAM_ROUTES) {
    const res = await route.call(from("203.0.113.5"));
    assert.equal(res.status, 429, route.name);
    assert.equal(await codeOf(res), "RATE_LIMITED", route.name);
  }
  for (const route of SWAP_ROUTES) assert.equal((await route.call(from("203.0.113.5"))).status, route.expected, route.name);
  for (const route of UPSTREAM_ROUTES) assert.equal((await route.call(from("203.0.113.6"))).status, route.expected, route.name);
  assert.equal(networkCalls, 0);
});

test("a call that its own route limit refuses spends no unit of the shared upstream limit", async () => {
  const askRoute = UPSTREAM_ROUTES.find((route) => route.name === "ask")!;
  const brandRoute = UPSTREAM_ROUTES.find((route) => route.name === "brand")!;
  for (let i = 0; i < askRoute.ownLimit!; i++) assert.equal((await askRoute.call(from("203.0.113.7"))).status, 400);
  for (let i = 0; i < 10; i++) assert.equal((await askRoute.call(from("203.0.113.7"))).status, 429);
  for (let i = 0; i < UPSTREAM_LIMIT - askRoute.ownLimit!; i++) {
    assert.equal((await brandRoute.call(from("203.0.113.7"))).status, 400);
  }
  assert.equal((await brandRoute.call(from("203.0.113.7"))).status, 429);
  assert.equal(networkCalls, 0);
});

test("the routes that can reach CoinGecko or Jupiter share one limit of 1000 calls a day per address", async (t) => {
  const start = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const routes = UPSTREAM_ROUTES.filter((route) => ["brand", "best", "wallet"].includes(route.name));
  for (let minute = 0; minute < 33; minute++) {
    t.mock.timers.setTime(start + minute * 60000);
    for (let i = 0; i < UPSTREAM_LIMIT; i++) {
      const route = routes[i % routes.length];
      assert.equal((await route.call(from("203.0.113.8"))).status, route.expected, route.name);
    }
  }
  t.mock.timers.setTime(start + 33 * 60000);
  for (let i = 0; i < 10; i++) assert.equal((await routes[i % routes.length].call(from("203.0.113.8"))).status, 400);
  for (const route of UPSTREAM_ROUTES) {
    const res = await route.call(from("203.0.113.8"));
    assert.equal(res.status, 429, route.name);
    assert.equal(await codeOf(res), "RATE_LIMITED", route.name);
  }
  assert.equal((await ROUTES[0].call(from("203.0.113.8"))).status, ROUTES[0].expected);
  for (const route of UPSTREAM_ROUTES) assert.equal((await route.call(from("203.0.113.9"))).status, route.expected, route.name);
  t.mock.timers.setTime(start + DAY_MS);
  for (const route of routes) assert.equal((await route.call(from("203.0.113.8"))).status, route.expected, route.name);
  assert.equal(networkCalls, 0);
});

test("a call that the shared upstream limit refuses spends no unit of the own day limit of ask or news", async () => {
  const brandRoute = UPSTREAM_ROUTES.find((route) => route.name === "brand")!;
  for (let i = 0; i < UPSTREAM_LIMIT; i++) assert.equal((await brandRoute.call(from("203.0.113.10"))).status, 400);
  for (const name of ["ask", "news"]) {
    const route = UPSTREAM_ROUTES.find((r) => r.name === name)!;
    for (let i = 0; i < 5; i++) assert.equal((await route.call(from("203.0.113.10"))).status, 429, name);
    assert.equal(await rateWindows().take(`${name}-day:203.0.113.10`, 1, DAY_MS, Date.now()), true, name);
  }
  assert.equal(networkCalls, 0);
});

test("a call inside every limit spends one unit of the own day limit and one of the shared day limit", async () => {
  const askRoute = UPSTREAM_ROUTES.find((route) => route.name === "ask")!;
  assert.equal((await askRoute.call(from("203.0.113.11"))).status, 400);
  assert.equal(await rateWindows().take("ask-day:203.0.113.11", 1, DAY_MS, Date.now()), false);
  assert.equal(await rateWindows().take("upstream-day:203.0.113.11", 1, DAY_MS, Date.now()), false);
});

test("brand, market and best have no limit of their own: the shared limit is their limit", async () => {
  for (const name of ["brand", "market", "best"]) {
    const route = UPSTREAM_ROUTES.find((r) => r.name === name)!;
    assert.equal((await route.call(from("203.0.113.12"))).status, 400);
    assert.equal(await rateWindows().take(`${name}:203.0.113.12`, 1, 60000, Date.now()), true, name);
  }
  assert.equal(await rateWindows().take("upstream:203.0.113.12", 1, 60000, Date.now()), false);
  assert.equal(await rateWindows().take("upstream-day:203.0.113.12", 1, DAY_MS, Date.now()), false);
});

function fixtureText(name: string): string {
  return readFileSync(new URL(`../../packages/core/__fixtures__/${name}`, import.meta.url), "utf8");
}

function answerFor(input: Parameters<typeof fetch>[0]): Response {
  const url = new URL(String(input));
  if (url.hostname === "api.jup.ag") return new Response(fixtureText("jup-quote-kox.json"));
  if (url.hostname !== "pro-api.coingecko.com") return new Response(fixtureText("mint-kox.json"));
  const path = url.pathname.replace("/api/v3", "");
  if (path === "/rwas/coca-cola") return new Response(fixtureText("rwa-coca-cola.json"));
  if (path === "/rwas/coca-cola/market_chart") return new Response(fixtureText("chart-coca-cola.json"));
  if (path.startsWith("/onchain/networks/solana/tokens/multi/")) return new Response(fixtureText("sol-tokens-coca-cola.json"));
  if (path.endsWith("/holders_chart")) return new Response(fixtureText("holders-kox.json"));
  return Response.json({ error: "not found" }, { status: 404 });
}

test("search, brand, market and best send Cache-Control: no-store on a 200 answer too", async () => {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => answerFor(input)) as typeof fetch;
  const calls = [
    search(get("/api/search?q=coca", from("203.0.113.13"))),
    brand(get("/api/brand/coca-cola", from("203.0.113.13")), paramsOf({ id: "coca-cola" })),
    best(get("/api/best/coca-cola?usd=5", from("203.0.113.13")), paramsOf({ id: "coca-cola" })),
    market(get("/api/market/coca-cola", from("203.0.113.13")), paramsOf({ id: "coca-cola" })),
  ];
  for (const res of await Promise.all(calls)) {
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal((await res.json()).attribution, "Data by CoinGecko API");
  }
});

test("brand sends the answers computed from the brand data of the same body", async () => {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => answerFor(input)) as typeof fetch;
  const res = await brand(get("/api/brand/coca-cola", from("203.0.113.14")), paramsOf({ id: "coca-cola" }));
  const { answers, ...data } = await res.json();
  assert.equal(res.status, 200);
  assert.deepEqual(answers, brandAnswers(data));
  assert.equal(answers.easy.level, 3);
  assert.equal(answers.ifBought?.stakeUsd, 10);
  assert.deepEqual(data.order, { minUsd: 1, maxUsd: 10000 });
});
