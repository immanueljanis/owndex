import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { clearCache } from "./cache.ts";
import { clearRateLimits, rateLimit } from "./rate-limit.ts";
import { loadRwaList } from "./rwa.ts";
import { GET as landing } from "../app/api/landing/route.ts";

const savedKey = process.env.COINGECKO_API_KEY;
const realFetch = globalThis.fetch;
let hosts: string[] = [];

function fixture(name: string): string {
  return readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8");
}

/** Answers the CoinGecko calls for Coca-Cola from fixtures and 404 for every other brand. Records each host. */
function coingecko(input: Parameters<typeof fetch>[0]): Response {
  const url = new URL(String(input));
  hosts.push(url.hostname);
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
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => coingecko(input)) as typeof fetch;
  await loadRwaList({ fetch: async () => Response.json(JSON.parse(fixture("rwas-list.json"))) });
});

after(() => {
  globalThis.fetch = realFetch;
  if (savedKey === undefined) delete process.env.COINGECKO_API_KEY;
  else process.env.COINGECKO_API_KEY = savedKey;
});

test("landing returns the five cards from CoinGecko only, with no Jupiter call", async () => {
  const res = await landing(from("203.0.113.20"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.equal(body.attribution, "Data by CoinGecko");
  assert.deepEqual(Object.keys(body.cards).sort(), ["aapl", "ko", "mcd", "meta", "nflx"]);
  assert.equal(body.cards.ko.id, "coca-cola");
  assert.ok(body.cards.ko.price > 0);
  assert.equal(body.cards.aapl, null);
  assert.ok(hosts.length > 0);
  assert.ok(hosts.every((host) => host === "pro-api.coingecko.com"), hosts.join(","));
});

test("landing spends no unit of the shared upstream limit", async () => {
  for (let i = 0; i < 31; i++) assert.equal((await landing(from("203.0.113.21"))).status, 200);
  assert.equal(rateLimit("upstream:203.0.113.21", 30, 60000, Date.now()), true);
  assert.equal(rateLimit("upstream-day:203.0.113.21", 1000, 86400000, Date.now()), true);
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
