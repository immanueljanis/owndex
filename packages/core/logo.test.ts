import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { clearCache } from "./cache.ts";
import { clearRateLimits } from "./rate-limit.ts";
import { GET } from "../../apps/api/routes/logo.ts";

const SVG = '<svg fill="#D00013" role="img" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><title>Coca-Cola</title><path d="M1 1h22v22H1z"/></svg>';
const realFetch = globalThis.fetch;
let calls: string[] = [];

/** Makes the CDN answer every request with `answer`, and records each requested URL. */
function cdn(answer: () => Response | Promise<Response>): void {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
    calls.push(String(input));
    return answer();
  }) as typeof fetch;
}

function logo(slug: string, query = "", ip = "203.0.113.30"): Promise<Response> {
  return GET(new Request(`http://localhost/api/logo/${slug}${query}`, { headers: { "x-forwarded-for": ip } }), { params: Promise.resolve({ slug }) });
}

async function errorOf(res: Response): Promise<{ code: string; message: string }> {
  return (await res.json()).error;
}

beforeEach(() => {
  clearCache();
  clearRateLimits();
  calls = [];
  cdn(() => new Response(SVG, { headers: { "content-type": "image/svg+xml" } }));
});

after(() => {
  globalThis.fetch = realFetch;
  clearCache();
  clearRateLimits();
});

test("logo answers the SVG of the CDN with the image headers and a public cache of 24 hours", async () => {
  const res = await logo("cocacola");
  assert.equal(res.status, 200);
  assert.equal(await res.text(), SVG);
  assert.equal(res.headers.get("content-type"), "image/svg+xml");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  assert.equal(res.headers.get("cache-control"), "public, max-age=86400");
  assert.deepEqual(calls, ["https://cdn.simpleicons.org/cocacola"]);
});

test("logo refuses a bad slug with 400 INVALID_INPUT before any upstream call", async () => {
  for (const slug of ["Coca", "coca-cola", "coca.cola", "..", "a%2Fb", "", "a".repeat(65)]) {
    const res = await logo(slug);
    assert.equal(res.status, 400, slug);
    assert.equal(res.headers.get("cache-control"), "no-store", slug);
    assert.equal((await errorOf(res)).code, "INVALID_INPUT", slug);
  }
  assert.equal((await logo("a".repeat(64))).status, 200);
  assert.equal(calls.length, 1);
});

test("logo draws the SVG in the color of the query and refuses a bad color", async () => {
  const res = await logo("cocacola", "?color=ffffff");
  assert.equal(await res.text(), SVG.replace('fill="#D00013"', 'fill="#ffffff"'));
  assert.equal((await logo("cocacola", "?color=0866FF").then((r) => r.text())).startsWith('<svg fill="#0866FF"'), true);
  for (const color of ["fff", "white", "#ffffff", "ffffffff", "gggggg", ""]) {
    const bad = await logo("cocacola", `?color=${encodeURIComponent(color)}`);
    assert.equal(bad.status, 400, color);
    assert.equal((await errorOf(bad)).code, "INVALID_INPUT", color);
  }
  assert.equal(calls.length, 1);
});

test("logo answers a repeat call from the cache, for each color, with one CDN call per slug", async () => {
  await logo("cocacola");
  await logo("cocacola", "?color=ffffff");
  const again = await logo("cocacola");
  assert.equal(again.status, 200);
  assert.equal(await again.text(), SVG);
  assert.deepEqual(calls, ["https://cdn.simpleicons.org/cocacola"]);
  await logo("nike");
  assert.equal(calls.length, 2);
});

test("logo keeps a logo for 24 hours", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 14) });
  await logo("cocacola");
  t.mock.timers.tick(24 * 60 * 60 * 1000 - 1);
  await logo("cocacola");
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await logo("cocacola");
  assert.equal(calls.length, 2);
});

test("logo answers 404 NOT_FOUND that a browser may keep for 10 minutes for a logo the CDN does not have, and keeps the miss for 10 minutes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 14) });
  cdn(() => new Response(null, { status: 404 }));
  const res = await logo("nosuchbrand");
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("cache-control"), "public, max-age=600");
  assert.deepEqual(await errorOf(res), { code: "NOT_FOUND", message: "No logo for this slug" });
  assert.equal((await logo("nosuchbrand")).status, 404);
  t.mock.timers.tick(10 * 60 * 1000 - 1);
  assert.equal((await logo("nosuchbrand")).status, 404);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await logo("nosuchbrand");
  assert.equal(calls.length, 2);
});

test("logo answers 502 UPSTREAM_ERROR for an SVG over 100 KB, a body that is not an SVG, a 5xx and a failed request", async () => {
  const answers: Array<() => Response | Promise<Response>> = [
    () => new Response(`<svg>${"x".repeat(100 * 1024)}</svg>`),
    () => new Response("<html>not a logo</html>"),
    () => new Response("down", { status: 503 }),
    () => Promise.reject(new TypeError("fetch failed")),
  ];
  for (const answer of answers) {
    clearCache();
    cdn(answer);
    const res = await logo("cocacola");
    assert.equal(res.status, 502);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal((await errorOf(res)).code, "UPSTREAM_ERROR");
  }
  cdn(() => new Response(`<svg>${"x".repeat(100 * 1024 - 11)}</svg>`));
  clearCache();
  assert.equal((await logo("cocacola")).status, 200);
});

test("logo keeps an upstream failure for 1 minute only", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 14) });
  cdn(() => new Response("down", { status: 503 }));
  await logo("cocacola");
  await logo("cocacola");
  assert.equal(calls.length, 1);
  t.mock.timers.tick(60 * 1000);
  cdn(() => new Response(SVG));
  assert.equal((await logo("cocacola")).status, 200);
});

test("logo refuses a cross-site request with 403 FORBIDDEN and no-store before any CDN request", async () => {
  const res = await GET(new Request("http://localhost/api/logo/cocacola", { headers: { "sec-fetch-site": "cross-site" } }), {
    params: Promise.resolve({ slug: "cocacola" }),
  });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal((await errorOf(res)).code, "FORBIDDEN");
  assert.equal(calls.length, 0);
});

test("logo cache hits spend no limit: 300 calls from one address all pass with one CDN request", async () => {
  for (let i = 0; i < 300; i++) assert.equal((await logo("cocacola", i % 2 ? "?color=ffffff" : "", "203.0.113.31")).status, 200);
  assert.equal(calls.length, 1);
});

test("logo allows one address 60 cache misses a minute, and a refused miss is not cached for others", async () => {
  for (let i = 0; i < 60; i++) assert.equal((await logo(`brand${i}`, "", "203.0.113.33")).status, 200);
  const limited = await logo("brand60", "", "203.0.113.33");
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("cache-control"), "no-store");
  assert.equal((await errorOf(limited)).code, "RATE_LIMITED");
  assert.equal(calls.length, 60);
  assert.equal((await logo("brand60", "", "203.0.113.34")).status, 200);
  assert.equal((await logo("brand0", "", "203.0.113.33")).status, 200);
});

test("logo sends at most 300 CDN requests a minute for the whole process and answers 503 BUSY after them", async () => {
  for (let i = 0; i < 300; i++) assert.equal((await logo(`brand${i}`, "", `203.0.113.${40 + Math.floor(i / 60)}`)).status, 200);
  const busy = await logo("brand300", "", "203.0.113.50");
  assert.equal(busy.status, 503);
  assert.equal((await errorOf(busy)).code, "BUSY");
  assert.equal(calls.length, 300);
});

test("logo refuses a CDN redirect", async () => {
  let init: RequestInit | undefined;
  globalThis.fetch = (async (_input: Parameters<typeof fetch>[0], given?: RequestInit) => {
    init = given;
    return new Response(SVG);
  }) as typeof fetch;
  await logo("cocacola");
  assert.equal(init?.redirect, "error");
});

test("no client file loads a logo from the CDN: the browser goes through /api/logo", () => {
  const roots = ["../../apps/web/components/", "../../apps/web/app/", "../../apps/web/lib/"];
  const files = roots.flatMap((root) =>
    readdirSync(new URL(root, import.meta.url), { recursive: true, encoding: "utf8" })
      .filter((name) => /\.(ts|tsx)$/.test(name) && !name.startsWith("api"))
      .map((name) => new URL(name.replaceAll("\\", "/"), new URL(root, import.meta.url))),
  );
  assert.ok(files.length > 20);
  assert.deepEqual(files.filter((url) => readFileSync(url, "utf8").includes("cdn.simpleicons.org")).map(String), []);
});
