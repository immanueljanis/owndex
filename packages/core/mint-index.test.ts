import { after, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AppError } from "./http.ts";
import { clearCache } from "./cache.ts";
import { clearRateLimits } from "./rate-limit.ts";
import type { Fetch } from "./cg.ts";
import { clearMintIndex, isStockMint, loadMintIndex, stripIssuerWords } from "./mint-index.ts";

function fixture(name: string): any {
  return JSON.parse(readFileSync(new URL(`./__fixtures__/${name}`, import.meta.url), "utf8"));
}

const KOX = "XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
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

type Setup = { xstocks?: any; issuers?: any; failIds?: string[]; failAll?: boolean; tokensById?: Record<string, unknown[]>; slowIds?: string[] };

function fakeFetch(setup: Setup = {}) {
  const calls: string[] = [];
  const state = { inFlight: 0, maxInFlight: 0 };
  const issuers = setup.issuers ?? fixture("issuers-list.json");
  const xstocks = setup.xstocks ?? fixture("issuer-xstocks.json");
  const impl: Fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    state.inFlight++;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    await new Promise((resolve) => setImmediate(resolve));
    state.inFlight--;
    const path = url.slice(url.indexOf("/api/v3") + 7).split("?")[0];
    const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (path === "/rwas/list") return ok(fixture("rwas-list.json"));
    if (path === "/rwas/issuers/list") return ok(issuers);
    const id = path.replace("/rwas/issuers/", "");
    if (setup.slowIds?.includes(id)) await new Promise((resolve) => setTimeout(resolve, 30));
    if (setup.failAll || setup.failIds?.includes(id)) return new Response("{}", { status: 500 });
    if (id === "xstocks-ecosystem") return ok(xstocks);
    return ok({ id, name: id, tokens: setup.tokensById?.[id] ?? [] });
  };
  return { impl, calls, state };
}

function withTokens(tokens: unknown[]) {
  const body = fixture("issuer-xstocks.json");
  body.tokens.push(...tokens);
  return body;
}

test("loadMintIndex keeps only tokens with a Solana mint", async () => {
  const xstocks = withTokens([
    { id: "eth-only-xstock", symbol: "ethx", name: "Eth Only xStock", platforms: { ethereum: "0xdcc1a2699441079da889b1f49e12b69cc791129b" } },
    { id: "empty-solana-xstock", symbol: "emptyx", name: "Empty xStock", platforms: { solana: "" } },
    { id: "bad-solana-xstock", symbol: "badx", name: "Bad xStock", platforms: { solana: "not/a mint?" } },
    { id: "no-platforms-xstock", symbol: "nopx", name: "No Platforms xStock" },
  ]);
  const index = await loadMintIndex({ fetch: fakeFetch({ xstocks }).impl });
  assert.equal(index.size, 4);
  assert.deepEqual(
    [...index.values()].map((m) => m.coinId).sort(),
    ["apple-xstock", "coca-cola-xstock", "meta-xstock", "starbucks-xstock"],
  );
});

test("loadMintIndex maps KOx to coca-cola", async () => {
  const index = await loadMintIndex({ fetch: fakeFetch().impl });
  assert.deepEqual(index.get(KOX), {
    mint: KOX,
    coinId: "coca-cola-xstock",
    symbol: "KOX",
    name: "Coca-Cola xStock",
    issuerId: "xstocks-ecosystem",
    issuerName: "xStocks",
    rwaId: "coca-cola",
  });
  assert.equal(index.get("Xsa62P5mvPszXL1krVUnU5ar38bBSVcWAB6fmPCo5Zu")?.rwaId, "meta-platforms");
  assert.equal(index.get("Xs9gd8SGbYQn9kkUYQayn46BdqQbvvUshEF6ZpRAzM7")?.rwaId, "starbucks");
  assert.equal(index.get("XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp")?.rwaId, "apple");
});

test("loadMintIndex sets rwaId to null for a stock with no RWA entry", async () => {
  const xstocks = withTokens([
    { id: "zzz-xstock", symbol: "zzzx", name: "Zzz Unlisted xStock", platforms: { solana: "XsZzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz" } },
  ]);
  const index = await loadMintIndex({ fetch: fakeFetch({ xstocks }).impl });
  assert.equal(index.get("XsZzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz")?.rwaId, null);
});

test("loadMintIndex gives a mint listed twice to the issuer first in the list", async () => {
  const dup = { id: "dinari-ko", symbol: "ko.d", name: "Coca-Cola xStock", platforms: { solana: KOX } };
  const index = await loadMintIndex({ fetch: fakeFetch({ tokensById: { "dinari-ecosystem": [dup] }, slowIds: ["dinari-ecosystem"] }).impl });
  assert.equal(index.get(KOX)?.issuerId, "dinari-ecosystem");
  assert.equal(index.get(KOX)?.coinId, "dinari-ko");
  assert.equal(index.size, 4);
});

test("stripIssuerWords removes issuer labels", () => {
  assert.equal(stripIssuerWords("Coca-Cola xStock"), "Coca-Cola");
  assert.equal(stripIssuerWords("Starbucks (Ondo Tokenized Stock)"), "Starbucks");
  assert.equal(stripIssuerWords("3M xStock"), "3M");
  assert.equal(stripIssuerWords("Apple rStock"), "Apple");
  assert.equal(stripIssuerWords("Nike bStock"), "Nike");
  assert.equal(stripIssuerWords("Meta Tokenized Stock"), "Meta");
  assert.equal(stripIssuerWords("Tesla Token"), "Tesla");
  assert.equal(stripIssuerWords("  Tesla xstock  "), "Tesla");
  assert.equal(stripIssuerWords("Tesla Motors (Dinari) xStock"), "Tesla Motors (Dinari)");
  assert.equal(stripIssuerWords("Tokenized Stock"), "Tokenized Stock");
  assert.equal(stripIssuerWords("Coca-Cola"), "Coca-Cola");
});

test("isStockMint is false for USDC and unknown mints", async () => {
  const { impl } = fakeFetch();
  assert.equal(await isStockMint(KOX, { fetch: impl }), true);
  assert.equal(await isStockMint(USDC, { fetch: impl }), false);
  assert.equal(await isStockMint("not a mint", { fetch: impl }), false);
});

test("loadMintIndex fetches once per day", async () => {
  const fake = fakeFetch();
  await loadMintIndex({ fetch: fake.impl });
  const callCount = fake.calls.length;
  await loadMintIndex({ fetch: fake.impl });
  assert.equal(fake.calls.length, callCount);
  assert.ok(fake.calls[0].startsWith("https://pro-api.coingecko.com/api/v3/"));
});

test("loadMintIndex runs at most 4 issuer requests at a time", async () => {
  const fake = fakeFetch();
  await loadMintIndex({ fetch: fake.impl });
  assert.ok(fake.state.maxInFlight > 1);
  assert.ok(fake.state.maxInFlight <= 4);
});

test("loadMintIndex skips an issuer id that is not a plain slug", async () => {
  const issuers = [
    ...fixture("issuers-list.json"),
    { id: "evil?x=1", name: "Evil" },
    { id: "../evil", name: "Evil" },
    { id: "Evil", name: "Evil" },
    { id: "", name: "Evil" },
    { id: 7, name: "Evil" },
    { id: "a".repeat(101), name: "Evil" },
  ];
  const fake = fakeFetch({ issuers });
  const index = await loadMintIndex({ fetch: fake.impl });
  assert.ok(index.has(KOX));
  assert.ok(fake.calls.every((url) => !/evil|Evil|aaaa/.test(url)));
});

test("loadMintIndex skips a failed issuer and keeps the rest", async () => {
  const fake = fakeFetch({ failIds: ["dinari-ecosystem", "paxos-ecosystem"] });
  const index = await loadMintIndex({ fetch: fake.impl });
  assert.equal(index.get(KOX)?.rwaId, "coca-cola");
  assert.equal(index.size, 4);
});

test("loadMintIndex throws UPSTREAM_ERROR and caches no index when every issuer fails, and asks the issuers again after 10 seconds", async () => {
  mock.timers.enable({ apis: ["Date"] });
  try {
    const down = fakeFetch({ failAll: true });
    await assert.rejects(loadMintIndex({ fetch: down.impl }), (err) => err instanceof AppError && err.code === "UPSTREAM_ERROR");
    const total = issuerBodyCalls(down.calls).length;
    assert.ok(total > 0);
    await assert.rejects(loadMintIndex({ fetch: down.impl }), (err) => err instanceof AppError && err.code === "UPSTREAM_ERROR");
    assert.equal(issuerBodyCalls(down.calls).length, total);
    mock.timers.tick(10001);
    const index = await loadMintIndex({ fetch: fakeFetch().impl });
    assert.ok(index.has(KOX));
  } finally {
    mock.timers.reset();
  }
});

test("loadMintIndex throws UPSTREAM_ERROR when the issuer list is not a list", async () => {
  await assert.rejects(
    loadMintIndex({ fetch: fakeFetch({ issuers: { error: "x" } }).impl }),
    (err) => err instanceof AppError && err.code === "UPSTREAM_ERROR",
  );
});

const PARTIAL_MS = 600000;
const DAY_MS = 24 * 60 * 60 * 1000;
const ZZZ = "XsZzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz";

function issuerListCalls(calls: string[]): number {
  return calls.filter((url) => url.includes("/rwas/issuers/list")).length;
}

test("loadMintIndex reloads a partial index after 10 minutes and a complete one only after 24 hours", async () => {
  mock.timers.enable({ apis: ["Date"] });
  try {
    const partial = fakeFetch({
      failIds: ["xstocks-ecosystem"],
      tokensById: { "dinari-ecosystem": [{ id: "zzz-xstock", symbol: "zzzx", name: "Zzz xStock", platforms: { solana: ZZZ } }] },
    });
    const first = await loadMintIndex({ fetch: partial.impl });
    assert.equal(first.has(KOX), false);
    assert.equal(first.has(ZZZ), true);
    mock.timers.tick(PARTIAL_MS - 1);
    await loadMintIndex({ fetch: partial.impl });
    assert.equal(issuerListCalls(partial.calls), 1);
    mock.timers.tick(2);
    const healed = fakeFetch();
    const second = await loadMintIndex({ fetch: healed.impl });
    assert.equal(issuerListCalls(healed.calls), 1);
    assert.equal(second.has(KOX), true);

    mock.timers.tick(PARTIAL_MS + 1);
    await loadMintIndex({ fetch: healed.impl });
    assert.equal(issuerListCalls(healed.calls), 1);
    mock.timers.tick(DAY_MS - PARTIAL_MS - 1);
    await loadMintIndex({ fetch: healed.impl });
    assert.equal(issuerListCalls(healed.calls), 2);
  } finally {
    mock.timers.reset();
  }
});

test("loadMintIndex does not treat a skipped invalid issuer id as a failed issuer", async () => {
  mock.timers.enable({ apis: ["Date"] });
  try {
    const fake = fakeFetch({ issuers: [...fixture("issuers-list.json"), { id: "../evil", name: "Evil" }] });
    await loadMintIndex({ fetch: fake.impl });
    mock.timers.tick(PARTIAL_MS + 1);
    await loadMintIndex({ fetch: fake.impl });
    assert.equal(issuerListCalls(fake.calls), 1);
  } finally {
    mock.timers.reset();
  }
});

const MID_MINUTE = Date.UTC(2026, 11, 11, 9, 0, 30);

const DINARI_TOKEN = { id: "zzz-xstock", symbol: "zzzx", name: "Zzz xStock", platforms: { solana: ZZZ } };

function withoutXstocks() {
  return fakeFetch({ failIds: ["xstocks-ecosystem"], tokensById: { "dinari-ecosystem": [DINARI_TOKEN] } });
}

function issuerBodyCalls(calls: string[]): string[] {
  return calls.filter((url) => /\/rwas\/issuers\/(?!list\?)/.test(url));
}

test("loadMintIndex rethrows BUSY, caches no index, and a rebuild fetches each issuer only once in all", async () => {
  mock.timers.enable({ apis: ["Date"], now: MID_MINUTE });
  process.env.CG_MINUTE_CAP = "5";
  try {
    const fake = fakeFetch();
    await assert.rejects(loadMintIndex({ fetch: fake.impl }), (err) => err instanceof AppError && err.code === "BUSY");
    assert.equal(fake.calls.length, 5);
    assert.equal(issuerBodyCalls(fake.calls).length, 3);
    delete process.env.CG_MINUTE_CAP;
    const index = await loadMintIndex({ fetch: fake.impl });
    assert.equal(index.get(KOX)?.rwaId, "coca-cola");
    const bodies = issuerBodyCalls(fake.calls);
    assert.equal(bodies.length, fixture("issuers-list.json").length);
    assert.equal(new Set(bodies).size, bodies.length);
  } finally {
    delete process.env.CG_MINUTE_CAP;
    mock.timers.reset();
  }
});

test("loadMintIndex does not turn a BUSY issuer call into a partial index that is cached for 10 minutes", async () => {
  mock.timers.enable({ apis: ["Date"], now: MID_MINUTE });
  process.env.CG_MINUTE_CAP = "4";
  try {
    await assert.rejects(loadMintIndex({ fetch: fakeFetch().impl }), (err) => err instanceof AppError && err.code === "BUSY");
    delete process.env.CG_MINUTE_CAP;
    const later = fakeFetch();
    assert.equal((await loadMintIndex({ fetch: later.impl })).has(KOX), true);
    assert.ok(issuerListCalls(later.calls) >= 1);
  } finally {
    delete process.env.CG_MINUTE_CAP;
    mock.timers.reset();
  }
});

test("loadMintIndex rebuilds a partial index by fetching only the issuer that failed", async () => {
  mock.timers.enable({ apis: ["Date"], now: MID_MINUTE });
  try {
    const partial = withoutXstocks();
    assert.equal((await loadMintIndex({ fetch: partial.impl })).has(KOX), false);
    assert.equal(issuerBodyCalls(partial.calls).length, fixture("issuers-list.json").length);
    mock.timers.tick(PARTIAL_MS + 1);
    const healed = fakeFetch();
    assert.equal((await loadMintIndex({ fetch: healed.impl })).has(KOX), true);
    assert.deepEqual(
      issuerBodyCalls(healed.calls).map((url) => new URL(url).pathname),
      ["/api/v3/rwas/issuers/xstocks-ecosystem"],
    );
  } finally {
    mock.timers.reset();
  }
});

test("loadMintIndex keeps each issuer body for 24 hours and fetches it again after that", async () => {
  mock.timers.enable({ apis: ["Date"], now: MID_MINUTE });
  try {
    const fake = withoutXstocks();
    await loadMintIndex({ fetch: fake.impl });
    const total = fixture("issuers-list.json").length;
    mock.timers.tick(DAY_MS - 1);
    const almost = fakeFetch();
    await loadMintIndex({ fetch: almost.impl });
    assert.equal(issuerBodyCalls(almost.calls).length, 1);
    mock.timers.tick(DAY_MS);
    const next = fakeFetch();
    await loadMintIndex({ fetch: next.impl });
    assert.equal(issuerBodyCalls(next.calls).length, total);
  } finally {
    mock.timers.reset();
  }
});

test("loadMintIndex serves the last complete index when the rebuild after 24 hours fails, and tries again after 10 minutes", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: MID_MINUTE });
  const logged = t.mock.method(console, "error", () => {});
  try {
    const first = await loadMintIndex({ fetch: fakeFetch().impl });
    assert.equal(first.get(KOX)?.rwaId, "coca-cola");
    mock.timers.tick(DAY_MS + 1);
    const down = fakeFetch({ failAll: true });
    const stale = await loadMintIndex({ fetch: down.impl });
    assert.equal(stale, first);
    const attempts = issuerBodyCalls(down.calls).length;
    assert.ok(attempts > 0);
    assert.equal(logged.mock.calls.length, 1);
    assert.equal(logged.mock.calls[0].arguments[0], "mint index: rebuild failed (UPSTREAM_ERROR), serving the last complete index");
    mock.timers.tick(PARTIAL_MS - 2);
    assert.equal(await loadMintIndex({ fetch: down.impl }), first);
    assert.equal(issuerBodyCalls(down.calls).length, attempts);
    mock.timers.tick(2);
    assert.equal(await loadMintIndex({ fetch: down.impl }), first);
    assert.ok(issuerBodyCalls(down.calls).length > attempts);
    mock.timers.tick(PARTIAL_MS + 1);
    const healed = fakeFetch({
      tokensById: { "dinari-ecosystem": [{ id: "zzz-xstock", symbol: "zzzx", name: "Zzz xStock", platforms: { solana: ZZZ } }] },
    });
    const fresh = await loadMintIndex({ fetch: healed.impl });
    assert.notEqual(fresh, first);
    assert.equal(fresh.has(ZZZ), true);
    assert.equal(fresh.has(KOX), true);
  } finally {
    mock.timers.reset();
  }
});

test("loadMintIndex serves the last complete index when the rebuild answers BUSY", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: MID_MINUTE });
  t.mock.method(console, "error", () => {});
  try {
    const first = await loadMintIndex({ fetch: fakeFetch().impl });
    mock.timers.tick(DAY_MS + 1);
    process.env.CG_MINUTE_CAP = "1";
    assert.equal(await loadMintIndex({ fetch: fakeFetch().impl }), first);
    assert.equal(await isStockMint(KOX, { fetch: fakeFetch().impl }), true);
  } finally {
    delete process.env.CG_MINUTE_CAP;
    mock.timers.reset();
  }
});

test("loadMintIndex does not keep a partial index as the last complete one", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: MID_MINUTE });
  t.mock.method(console, "error", () => {});
  try {
    assert.equal((await loadMintIndex({ fetch: withoutXstocks().impl })).has(KOX), false);
    mock.timers.tick(PARTIAL_MS + 1);
    process.env.CG_MINUTE_CAP = "1";
    await assert.rejects(loadMintIndex({ fetch: fakeFetch().impl }), (err) => err instanceof AppError && err.code === "BUSY");
  } finally {
    delete process.env.CG_MINUTE_CAP;
    mock.timers.reset();
  }
});

test("loadMintIndex still throws when the first build fails, with nothing to serve", async () => {
  await assert.rejects(
    loadMintIndex({ fetch: fakeFetch({ failAll: true }).impl }),
    (err) => err instanceof AppError && err.code === "UPSTREAM_ERROR",
  );
});

test("loadMintIndex keeps the mints of the last complete index when a rebuild after 24 hours is partial", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: MID_MINUTE });
  t.mock.method(console, "error", () => {});
  try {
    assert.equal((await loadMintIndex({ fetch: fakeFetch().impl })).has(KOX), true);
    mock.timers.tick(DAY_MS + 1);
    const partial = withoutXstocks();
    assert.equal((await loadMintIndex({ fetch: partial.impl })).get(KOX)?.rwaId, "coca-cola");
    assert.equal(await isStockMint(KOX, { fetch: partial.impl }), true);
  } finally {
    mock.timers.reset();
  }
});
