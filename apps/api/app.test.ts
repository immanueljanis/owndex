import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { app } from "./app.ts";
import { GET as catchAllGet, POST as catchAllPost } from "../web/app/api/[...path]/route.ts";
import { GET as healthGet } from "../web/app/health/route.ts";
import { clearCache } from "@owndex/core/cache.ts";
import { clearRateLimits, rateWindows } from "@owndex/core/rate-limit.ts";
import { loadRwaList } from "@owndex/core/rwa.ts";

type Handler = (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

/**
 * Every route file of `apps/api/routes`, the one method that it exports and the path that the app must serve it at.
 * `sample` is a call that the route answers with no upstream data: bad input for most routes, and for landing a call
 * whose brands all fail, so that every card is null.
 */
const TABLE: { file: string; method: string; path: string; sample: string; params: Record<string, string> }[] = [
  { file: "ask.ts", method: "POST", path: "/api/ask", sample: "/api/ask", params: {} },
  { file: "best.ts", method: "GET", path: "/api/best/:id", sample: "/api/best/BAD?usd=5", params: { id: "BAD" } },
  { file: "brand.ts", method: "GET", path: "/api/brand/:id", sample: "/api/brand/BAD", params: { id: "BAD" } },
  { file: "detect.ts", method: "POST", path: "/api/detect", sample: "/api/detect", params: {} },
  { file: "landing.ts", method: "GET", path: "/api/landing", sample: "/api/landing", params: {} },
  { file: "logo.ts", method: "GET", path: "/api/logo/:slug", sample: "/api/logo/BAD", params: { slug: "BAD" } },
  { file: "news.ts", method: "GET", path: "/api/news/:id", sample: "/api/news/no-such-brand", params: { id: "no-such-brand" } },
  { file: "search.ts", method: "GET", path: "/api/search", sample: "/api/search?q=", params: {} },
  { file: "swap-execute.ts", method: "POST", path: "/api/swap/execute", sample: "/api/swap/execute", params: {} },
  { file: "swap-order.ts", method: "POST", path: "/api/swap/order", sample: "/api/swap/order", params: {} },
  { file: "wallet.ts", method: "GET", path: "/api/wallet/:address", sample: "/api/wallet/abc", params: { address: "abc" } },
];

const rwaList = JSON.parse(readFileSync(new URL("../../packages/core/__fixtures__/rwas-list.json", import.meta.url), "utf8"));
const savedKey = process.env.COINGECKO_API_KEY;
const realFetch = globalThis.fetch;
let lastIp = 0;

beforeEach(async () => {
  process.env.COINGECKO_API_KEY = "test-key-value";
  clearCache();
  clearRateLimits();
  globalThis.fetch = (async () => {
    throw new Error("an app test must not reach the network");
  }) as typeof fetch;
  await loadRwaList({ fetch: async () => Response.json(rwaList) });
});

after(() => {
  globalThis.fetch = realFetch;
  if (savedKey === undefined) delete process.env.COINGECKO_API_KEY;
  else process.env.COINGECKO_API_KEY = savedKey;
  clearCache();
  clearRateLimits();
});

/**
 * A request from a new client address each time, so no call spends the limit of another. A POST sends `{}` unless `body`
 * is given, with the Content-Length header that a real HTTP client sends.
 */
function call(method: string, path: string, body?: string, headers: Record<string, string> = {}): Request {
  lastIp++;
  const sent = method === "POST" ? (body ?? "{}") : undefined;
  const length: Record<string, string> = sent === undefined ? {} : { "content-length": String(Buffer.byteLength(sent)) };
  return new Request(`http://localhost${path}`, {
    method,
    body: sent,
    headers: { "x-forwarded-for": `198.51.100.${lastIp}`, ...length, ...headers },
  });
}

async function answer(res: Response): Promise<{ status: number; cacheControl: string | null; body: unknown }> {
  return { status: res.status, cacheControl: res.headers.get("cache-control"), body: await res.json() };
}

test("server/routes holds exactly the route files of the table", () => {
  const files = readdirSync(new URL("./routes/", import.meta.url)).filter((name) => !name.endsWith(".test.ts"));
  assert.deepEqual(files.sort(), TABLE.map((row) => row.file).sort());
});

test("the app registers exactly the routes of the table under /api", () => {
  const registered = app.routes.filter((route) => route.path.startsWith("/api/") && route.method !== "ALL");
  assert.deepEqual(registered.map((route) => `${route.method} ${route.path}`).sort(), TABLE.map((row) => `${row.method} ${row.path}`).sort());
});

for (const row of TABLE) {
  test(`${row.method} ${row.path} reaches the ${row.method} export of server/routes/${row.file}`, async () => {
    const mod: Record<string, Handler> = await import(`./routes/${row.file}`);
    assert.deepEqual(Object.keys(mod), [row.method]);
    const direct = await answer(await mod[row.method](call(row.method, row.sample), { params: Promise.resolve(row.params) }));
    const served = await answer(await app.request(call(row.method, row.sample)));
    assert.deepEqual(served, direct);
    assert.equal(served.cacheControl, "no-store");
  });
}

test("the logo route answers its SVG and its 404 through the app with its own headers", async () => {
  const svg = '<svg fill="#D00013" xmlns="http://www.w3.org/2000/svg"><path d="M1 1h22v22H1z"/></svg>';
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) =>
    String(input).endsWith("/cocacola") ? new Response(svg) : new Response("", { status: 404 })) as typeof fetch;
  const found = await app.request(call("GET", "/api/logo/cocacola?color=000000"));
  assert.equal(found.status, 200);
  assert.equal(await found.text(), svg.replace("#D00013", "#000000"));
  assert.equal(found.headers.get("content-type"), "image/svg+xml");
  assert.equal(found.headers.get("x-content-type-options"), "nosniff");
  assert.equal(found.headers.get("content-security-policy"), "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  assert.equal(found.headers.get("cache-control"), "public, max-age=86400");
  const missing = await app.request(call("GET", "/api/logo/nosuchlogo"));
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("cache-control"), "public, max-age=600");
});

test("app/api holds only the catch-all route", () => {
  const root = fileURLToPath(new URL("../web/app/api/", import.meta.url));
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll("\\", "/"));
  assert.deepEqual(files, ["[...path]/route.ts"]);
});

test("an unknown path and a known path with another method answer 404 NOT_FOUND in the error body, with no-store", async () => {
  for (const req of [call("GET", "/api/nope"), call("GET", "/nope"), call("GET", "/api/ask")]) {
    const res = await answer(await app.request(req));
    assert.deepEqual(res, { status: 404, cacheControl: "no-store", body: { error: { code: "NOT_FOUND", message: "No such route" } } });
  }
});

test("GET /health answers 200 { ok: true } with no-store, with no limit and no network call", async () => {
  for (let i = 0; i < 150; i++) {
    const res = await answer(await app.request(new Request("http://localhost/health", { headers: { "x-forwarded-for": "198.51.100.250" } })));
    assert.deepEqual(res, { status: 200, cacheControl: "no-store", body: { ok: true } });
  }
});

/**
 * A POST of `size` bytes from `ip`. With `withLength` it carries a Content-Length header, which the app checks before the
 * route runs; without it the body is a stream of unknown length, which the route reads under its own cap.
 */
function upload(path: string, size: number, ip: string, withLength: boolean): Request {
  const body = "x".repeat(size);
  const headers: Record<string, string> = { "x-forwarded-for": ip };
  if (withLength) return new Request(`http://localhost${path}`, { method: "POST", body, headers: { ...headers, "content-length": String(size) } });
  return new Request(`http://localhost${path}`, { method: "POST", body: new Blob([body]).stream(), headers, duplex: "half" } as RequestInit);
}

const OVERSIZED = [
  { path: "/api/detect", limitKey: "detect", size: 2_200_001 },
  { path: "/api/ask", limitKey: "ask", size: 64 * 1024 + 1 },
  { path: "/api/swap/order", limitKey: "swap-order", size: 64 * 1024 + 1 },
];

for (const row of OVERSIZED) {
  test(`${row.path} refuses a declared ${row.size} bytes as INVALID_INPUT before the route runs`, async () => {
    const res = await answer(await app.request(upload(row.path, row.size, "198.51.100.251", true)));
    assert.deepEqual(res, { status: 400, cacheControl: "no-store", body: { error: { code: "INVALID_INPUT", message: "Body is too large" } } });
    assert.equal(await rateWindows().take(`${row.limitKey}:198.51.100.251`, 1, 60000, Date.now()), true);
  });

  test(`${row.path} passes ${row.size} bytes of unknown length to the route, which refuses them under its own cap`, async () => {
    const res = await answer(await app.request(upload(row.path, row.size, "198.51.100.249", false)));
    assert.deepEqual(res, { status: 400, cacheControl: "no-store", body: { error: { code: "INVALID_INPUT", message: "Body is too large" } } });
    assert.equal(await rateWindows().take(`${row.limitKey}:198.51.100.249`, 1, 60000, Date.now()), false);
  });
}

test("a body of exactly the app limit reaches the route, which spends its own limit unit", async () => {
  await app.request(upload("/api/swap/order", 64 * 1024, "198.51.100.253", true));
  assert.equal(await rateWindows().take("swap-order:198.51.100.253", 1, 60000, Date.now()), false);
  await app.request(upload("/api/detect", 2_200_000, "198.51.100.254", true));
  assert.equal(await rateWindows().take("detect:198.51.100.254", 1, 60000, Date.now()), false);
});

test("a cross-site request with an oversized body answers 403 FORBIDDEN, not the body error", async () => {
  const req = upload("/api/ask", 64 * 1024 + 1, "198.51.100.250", true);
  req.headers.set("sec-fetch-site", "cross-site");
  const res = await answer(await app.request(req));
  assert.equal(res.status, 403);
  assert.deepEqual(res.body, { error: { code: "FORBIDDEN", message: "Cross-site request refused" } });
});

test("a path with a trailing slash reaches the same route", async () => {
  const res = await answer(await app.request(call("GET", "/api/search/?q=")));
  assert.equal(res.status, 400);
  assert.deepEqual(res.body, { error: { code: "INVALID_INPUT", message: "q must be 1 to 60 characters" } });
});

test("/api/detect takes a body over 64 KB into the route, which reads it under its own limit", async () => {
  const res = await answer(await app.request(upload("/api/detect", 64 * 1024 + 1, "198.51.100.252", true)));
  assert.deepEqual(res.body, { error: { code: "INVALID_INPUT", message: "Body must be JSON" } });
  assert.equal(await rateWindows().take("detect:198.51.100.252", 1, 60000, Date.now()), false);
});

test("the Next /health route answers from the Hono app", async () => {
  assert.deepEqual(await answer(await healthGet(new Request("http://localhost/health"))), { status: 200, cacheControl: "no-store", body: { ok: true } });
});

test("the Next catch-all passes a GET and a POST through to the Hono app", async () => {
  const search = await answer(await catchAllGet(call("GET", "/api/search?q=")));
  assert.equal(search.status, 400);
  assert.deepEqual(search.body, { error: { code: "INVALID_INPUT", message: "q must be 1 to 60 characters" } });
  const order = await answer(await catchAllPost(call("POST", "/api/swap/order")));
  assert.equal(order.status, 400);
  assert.equal((order.body as { error: { code: string } }).error.code, "INVALID_INPUT");
  const unknown = await answer(await catchAllGet(call("GET", "/api/nope")));
  assert.equal(unknown.status, 404);
});
