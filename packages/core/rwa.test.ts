import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AppError } from "./http.ts";
import { clearCache } from "./cache.ts";
import type { Fetch } from "./cg.ts";
import { loadRwaList, matchBrand, normalizeName, searchRwa, type RwaEntry } from "./rwa.ts";

const fixture = readFileSync(new URL("./__fixtures__/rwas-list.json", import.meta.url), "utf8");
const savedKey = process.env.COINGECKO_API_KEY;

beforeEach(() => {
  process.env.COINGECKO_API_KEY = "test-key-value";
  clearCache();
});

after(() => {
  if (savedKey === undefined) delete process.env.COINGECKO_API_KEY;
  else process.env.COINGECKO_API_KEY = savedKey;
});

function listFetch(body: string = fixture) {
  const calls: string[] = [];
  const impl: Fetch = async (input) => {
    calls.push(String(input));
    return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
  };
  return { impl, calls };
}

async function load(): Promise<RwaEntry[]> {
  return loadRwaList({ fetch: listFetch().impl });
}

test("loadRwaList keeps stocks and etfs only", async () => {
  const list = await load();
  const ids = list.map((e) => e.id);
  assert.ok(!ids.includes("gold"));
  assert.ok(!ids.includes("crude-oil-brent-futures"));
  assert.equal(list.length, 13);
  assert.deepEqual(
    list.find((e) => e.id === "coca-cola"),
    { id: "coca-cola", symbol: "KO", name: "Coca-Cola", assetType: "stock" },
  );
  assert.equal(list.find((e) => e.id === "spdr-s-p-500-etf-trust")?.assetType, "etf");
  assert.ok(list.every((e) => e.symbol === e.symbol.toUpperCase()));
});

test("loadRwaList fetches once per day and rejects a body that is not a list", async () => {
  const first = listFetch();
  await loadRwaList({ fetch: first.impl });
  await loadRwaList({ fetch: first.impl });
  assert.equal(first.calls.length, 1);
  assert.ok(first.calls[0].startsWith("https://pro-api.coingecko.com/api/v3/rwas/list"));
  clearCache();
  await assert.rejects(
    loadRwaList({ fetch: listFetch('{"error":"x"}').impl }),
    (err) => err instanceof AppError && err.code === "UPSTREAM_ERROR",
  );
});

test("normalizeName drops punctuation and company words", () => {
  assert.equal(normalizeName("The Coca-Cola Company"), "coca cola");
  assert.equal(normalizeName("Alphabet Inc."), "alphabet");
  assert.equal(normalizeName("SPDR S&P 500 ETF Trust"), "spdr s and p 500 etf trust");
  assert.equal(normalizeName("  McDonald's   Corp "), "mcdonald s");
  assert.equal(normalizeName("The Co."), "");
});

test("matchBrand matches the ticker first", async () => {
  const list = await load();
  assert.equal(matchBrand(list, { ticker: "ko" })?.id, "coca-cola");
  assert.equal(matchBrand(list, { ticker: "META" })?.id, "meta-platforms");
  assert.equal(matchBrand(list, { ticker: "NASDAQ:META" })?.id, "meta-platforms");
  assert.equal(matchBrand(list, { ticker: "META", name: "Coca-Cola" })?.id, "meta-platforms");
  assert.equal(matchBrand(list, { ticker: "ZZZ", name: "Coca-Cola" })?.id, "coca-cola");
  assert.equal(matchBrand(list, { ticker: "bz" })?.id, "kanzhun");
});

test("matchBrand matches the exact normalized name before a prefix", async () => {
  const list = await load();
  assert.equal(matchBrand(list, { parentCompany: "The Coca-Cola Company" })?.id, "coca-cola");
  assert.equal(matchBrand(list, { parentCompany: "Coca-Cola Consolidated, Inc." })?.id, "coca-cola-consolidated");
  assert.equal(matchBrand(list, { parentCompany: null, name: "Starbucks" })?.id, "starbucks");
  assert.equal(matchBrand(list, { name: "Meta" })?.id, "meta-platforms");
});

test("matchBrand matches a prefix only at a word boundary", () => {
  const metalla: RwaEntry = { id: "metalla-royalty", symbol: "MTAL", name: "Metalla Royalty", assetType: "stock" };
  const meta: RwaEntry = { id: "meta-platforms", symbol: "META", name: "Meta Platforms", assetType: "stock" };
  assert.equal(matchBrand([metalla, meta], { name: "Meta" })?.id, "meta-platforms");
  assert.equal(matchBrand([metalla], { name: "Meta" }), null);
});

test("matchBrand tries the parent company before the name", async () => {
  const list = await load();
  assert.equal(matchBrand(list, { parentCompany: "Nike, Inc.", name: "Starbucks" })?.id, "nike");
  assert.equal(matchBrand(list, { parentCompany: "Unknown Holdings", name: "Starbucks" })?.id, "starbucks");
});

test("matchBrand breaks a prefix tie by shorter name, then id", async () => {
  const list = await load();
  assert.equal(matchBrand(list, { parentCompany: "Alphabet Inc." })?.id, "alphabet-class-a");
  const tie: RwaEntry[] = [
    { id: "zeta", symbol: "ZZ", name: "Acme Long Name", assetType: "stock" },
    { id: "beta", symbol: "BB", name: "Acme Short", assetType: "stock" },
    { id: "alpha", symbol: "AA", name: "Acme Short", assetType: "stock" },
  ];
  assert.equal(matchBrand(tie, { name: "Acme" })?.id, "alpha");
});

test("matchBrand prefers a symbol without a dot", async () => {
  const list = await load();
  assert.equal(matchBrand(list, { name: "Sony" })?.id, "sony-group");
});

test("matchBrand returns null for an unknown brand", async () => {
  const list = await load();
  assert.equal(matchBrand(list, { name: "Indomie" }), null);
  assert.equal(matchBrand(list, { ticker: "XYZ123" }), null);
  assert.equal(matchBrand(list, {}), null);
  assert.equal(matchBrand(list, { ticker: " ", name: "", parentCompany: "The Co." }), null);
});

test("searchRwa ranks a prefix match first", async () => {
  const list = await load();
  assert.equal(searchRwa(list, "coca")[0].id, "coca-cola");
  assert.deepEqual(searchRwa(list, ""), []);
  assert.deepEqual(searchRwa(list, "   "), []);
  assert.deepEqual(searchRwa(list, "indomie"), []);
});

test("searchRwa puts a symbol match first, then name prefixes, then names that contain the text", async () => {
  const list = await load();
  assert.equal(searchRwa(list, "ko")[0].id, "coca-cola");
  assert.deepEqual(
    searchRwa(list, "cola").map((e) => e.id),
    ["coca-cola", "coca-cola-consolidated"],
  );
  assert.deepEqual(
    searchRwa(list, "alphabet").map((e) => e.id),
    ["alphabet-class-a", "alphabet-class-c"],
  );
  assert.equal(searchRwa(list, "a", 3).length, 3);
});

test("loadRwaList keeps a failed or invalid list answer for 10 seconds, then asks again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const down: string[] = [];
  const failing: Fetch = async (input) => {
    down.push(String(input));
    return new Response("{}", { status: 503 });
  };
  for (let i = 0; i < 5; i++) {
    await assert.rejects(loadRwaList({ fetch: failing }), (err) => err instanceof AppError && err.code === "UPSTREAM_ERROR");
  }
  assert.equal(down.length, 1);
  t.mock.timers.setTime(1_000_000 + 10_001);
  const up = listFetch();
  assert.equal((await loadRwaList({ fetch: up.impl })).length, 13);
  assert.equal(up.calls.length, 1);

  clearCache();
  const invalid = listFetch('{"error":"x"}');
  await assert.rejects(loadRwaList({ fetch: invalid.impl }));
  await assert.rejects(loadRwaList({ fetch: invalid.impl }));
  assert.equal(invalid.calls.length, 1);
  t.mock.timers.setTime(1_000_000 + 20_002);
  assert.equal((await loadRwaList({ fetch: listFetch().impl })).length, 13);
});
