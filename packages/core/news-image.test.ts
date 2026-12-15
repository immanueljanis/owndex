import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { clearCache } from "./cache.ts";
import { allowPageImage, clearNewsImages, getNewsImage, isNewsImageUrl, pageImage, shareImageOf } from "./news-image.ts";
import { clearRateLimits } from "./rate-limit.ts";
import { GET } from "../../apps/api/routes/news-image.ts";

const JPEG = Buffer.concat([Buffer.from("ffd8ffe000104a46494600010100", "hex"), Buffer.alloc(64, 7)]);
const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), Buffer.alloc(32, 1)]);
const IMAGE_URL = "https://assets.coingecko.com/articles/images/108937078/large/open-uri20261201-1-1hbmmz.?1796164287";
const MAX_BYTES = 2 * 1024 * 1024;
const realFetch = globalThis.fetch;
let calls: Array<{ url: string; init: RequestInit | undefined }> = [];

/** Makes the image host answer every request with `answer`, and records each request. */
function host(answer: (url: string) => Response | Promise<Response>): void {
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return answer(String(input));
  }) as typeof fetch;
}

function image(url: string | null, ip = "203.0.113.40", headers: Record<string, string> = {}): Promise<Response> {
  const query = url === null ? "" : `?url=${encodeURIComponent(url)}`;
  return GET(new Request(`http://localhost/api/news-image${query}`, { headers: { "x-forwarded-for": ip, ...headers } }));
}

async function codeOf(res: Response): Promise<string> {
  return (await res.json()).error.code;
}

let server: Server;
let origin = "";

before(async () => {
  server = createServer((req, res) => {
    if (req.url === "/redirect") {
      res.writeHead(302, { location: "/image" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "image/jpeg" });
    res.end(JPEG);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

beforeEach(() => {
  clearCache();
  clearRateLimits();
  clearNewsImages();
  calls = [];
  host(() => new Response(JPEG, { headers: { "content-type": "image/jpeg" } }));
});

after(() => {
  globalThis.fetch = realFetch;
  server.close();
  clearNewsImages();
  clearRateLimits();
});

test("news-image answers the image with the type of its bytes, nosniff, a sandbox policy and a public cache of 24 hours", async () => {
  const res = await image(IMAGE_URL);
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), JPEG);
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("content-security-policy"), "default-src 'none'; sandbox");
  assert.equal(res.headers.get("cache-control"), "public, max-age=86400");
  assert.deepEqual(calls.map((c) => c.url), [IMAGE_URL]);
  host(() => new Response(PNG, { headers: { "content-type": "text/html" } }));
  const png = await image("https://coin-images.coingecko.com/posts/images/1/large/a.png?1");
  assert.equal(png.headers.get("content-type"), "image/png");
});

test("news-image refuses any other host with 400 INVALID_INPUT before any request", async () => {
  const urls = [
    "https://evil.example/a.jpg",
    "https://coingecko.com/a.jpg",
    "https://www.coingecko.com/a.jpg",
    "https://assets.coingecko.com.evil.example/a.jpg",
    "https://evil.example/https://assets.coingecko.com/a.jpg",
    "https://assets.coingecko.com@evil.example/a.jpg",
    "https://user:pass@assets.coingecko.com/a.jpg",
    "https://assets.coingecko.com:8443/a.jpg",
    "https://127.0.0.1/a.jpg",
    `https://assets.coingecko.com/${"a".repeat(2048)}`,
    "not a url",
    "",
  ];
  for (const url of urls) {
    const res = await image(url);
    assert.equal(res.status, 400, url);
    assert.equal(res.headers.get("cache-control"), "no-store", url);
    assert.equal(await codeOf(res), "INVALID_INPUT", url);
  }
  assert.equal((await image(null)).status, 400);
  assert.equal(calls.length, 0);
});

test("news-image refuses a url that is not https with 400 INVALID_INPUT before any request", async () => {
  for (const url of ["http://assets.coingecko.com/a.jpg", "//assets.coingecko.com/a.jpg", "ftp://assets.coingecko.com/a.jpg", "data:image/png;base64,iVBORw0KGgo=", "javascript:alert(1)", "wss://assets.coingecko.com/a"]) {
    const res = await image(url);
    assert.equal(res.status, 400, url);
    assert.equal(await codeOf(res), "INVALID_INPUT", url);
  }
  assert.equal(calls.length, 0);
});

test("isNewsImageUrl accepts only https urls on the two CoinGecko image hosts", () => {
  assert.equal(isNewsImageUrl(IMAGE_URL), true);
  assert.equal(isNewsImageUrl("https://coin-images.coingecko.com/a.png"), true);
  assert.equal(isNewsImageUrl("https://ASSETS.coingecko.com/a.png"), true);
  for (const value of ["http://assets.coingecko.com/a.png", "https://images.coingecko.com/a.png", 5, null, undefined, {}]) {
    assert.equal(isNewsImageUrl(value), false, String(value));
  }
});

test("news-image refuses a redirect: the request asks fetch to fail on one, and a real redirect answers 502 UPSTREAM_ERROR", async (t) => {
  t.mock.method(console, "error", () => {});
  await image(IMAGE_URL);
  assert.equal(calls[0].init?.redirect, "error");
  clearNewsImages();
  globalThis.fetch = ((_input: Parameters<typeof fetch>[0], init?: RequestInit) => realFetch(`${origin}/redirect`, init)) as typeof fetch;
  const res = await image(IMAGE_URL);
  assert.equal(res.status, 502);
  assert.equal(await codeOf(res), "UPSTREAM_ERROR");
  clearNewsImages();
  host(() => new Response(null, { status: 302, headers: { location: "https://evil.example/a.jpg" } }));
  assert.equal((await image(IMAGE_URL)).status, 502);
});

test("news-image answers 502 UPSTREAM_ERROR for a body that is not an image, whatever its content type says", async () => {
  const bodies: Array<[string, BodyInit]> = [
    ["image/png", "<html><script>alert(1)</script></html>"],
    ["image/svg+xml", '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ["image/jpeg", Buffer.alloc(0)],
    ["image/jpeg", Buffer.from("ffd8", "hex")],
    ["text/plain", "hello"],
  ];
  for (const [type, body] of bodies) {
    clearNewsImages();
    host(() => new Response(body, { headers: { "content-type": type } }));
    const res = await image(IMAGE_URL);
    assert.equal(res.status, 502, type);
    assert.equal(res.headers.get("content-type")?.startsWith("application/json"), true, type);
    assert.equal(await codeOf(res), "UPSTREAM_ERROR", type);
  }
});

test("news-image answers 502 UPSTREAM_ERROR for a body over 2 MB and serves one of exactly 2 MB", async () => {
  const atLimit = Buffer.concat([JPEG, Buffer.alloc(MAX_BYTES - JPEG.length)]);
  host(() => new Response(Buffer.concat([atLimit, Buffer.alloc(1)])));
  const over = await image(IMAGE_URL);
  assert.equal(over.status, 502);
  assert.equal(await codeOf(over), "UPSTREAM_ERROR");
  clearNewsImages();
  host(() => new Response(atLimit));
  const res = await image(IMAGE_URL);
  assert.equal(res.status, 200);
  assert.equal((await res.arrayBuffer()).byteLength, MAX_BYTES);
});

test("news-image answers 404 NOT_FOUND for a missing image, 502 for another status or a failed request, and logs no upstream text", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  host(() => new Response("gone", { status: 404 }));
  assert.equal(await codeOf(await image(IMAGE_URL)), "NOT_FOUND");
  host(() => new Response("broken", { status: 500 }));
  assert.equal(await codeOf(await image(`${IMAGE_URL}&b`)), "UPSTREAM_ERROR");
  host(() => {
    throw new Error("socket closed SECRET-UPSTREAM");
  });
  assert.equal(await codeOf(await image(`${IMAGE_URL}&c`)), "UPSTREAM_ERROR");
  assert.deepEqual(log.mock.calls.map((c) => c.arguments), [["news-image: request failed"]]);
});

test("news-image keeps an image for 24 hours and a failure for 10 minutes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 15, 12) });
  await image(IMAGE_URL);
  t.mock.timers.tick(24 * 60 * 60 * 1000 - 1);
  assert.equal((await image(IMAGE_URL)).status, 200);
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await image(IMAGE_URL);
  assert.equal(calls.length, 2);
  const missing = `${IMAGE_URL}&missing`;
  host(() => new Response("gone", { status: 404 }));
  await image(missing);
  t.mock.timers.tick(10 * 60 * 1000 - 1);
  assert.equal((await image(missing)).status, 404);
  assert.equal(calls.length, 3);
  t.mock.timers.tick(1);
  await image(missing);
  assert.equal(calls.length, 4);
});

test("news-image holds at most 300 entries and 32 MB, and drops the least recently used entry first", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 15, 12) });
  const minute = () => t.mock.timers.tick(60_000);
  for (let i = 0; i < 300; i++) await image(`${IMAGE_URL}&n=${i}`, `198.18.0.${i % 250}`);
  assert.equal(calls.length, 300);
  minute();
  await image(`${IMAGE_URL}&n=0`);
  await image(`${IMAGE_URL}&n=300`);
  assert.equal(calls.length, 301);
  await image(`${IMAGE_URL}&n=0`);
  assert.equal(calls.length, 301);
  await image(`${IMAGE_URL}&n=1`);
  assert.equal(calls.length, 302);
  clearNewsImages();
  calls = [];
  minute();
  const big = Buffer.concat([JPEG, Buffer.alloc(MAX_BYTES - JPEG.length)]);
  host(() => new Response(big));
  for (let i = 0; i < 17; i++) await image(`${IMAGE_URL}&big=${i}`);
  await image(`${IMAGE_URL}&big=16`);
  assert.equal(calls.length, 17);
  await image(`${IMAGE_URL}&big=0`);
  assert.equal(calls.length, 18);
});

test("news-image cache hits spend no limit, one address gets 60 misses a minute, and a refused miss is not stored", async () => {
  await image(IMAGE_URL, "198.51.100.40");
  for (let i = 0; i < 200; i++) assert.equal((await image(IMAGE_URL, "198.51.100.41")).status, 200);
  assert.equal(calls.length, 1);
  for (let i = 0; i < 60; i++) assert.equal((await image(`${IMAGE_URL}&m=${i}`, "198.51.100.42")).status, 200);
  const refused = await image(`${IMAGE_URL}&m=60`, "198.51.100.42");
  assert.equal(refused.status, 429);
  assert.equal(await codeOf(refused), "RATE_LIMITED");
  assert.equal((await image(`${IMAGE_URL}&m=60`, "198.51.100.43")).status, 200);
  assert.equal(calls.length, 62);
});

test("news-image sends at most 300 image requests a minute for the whole process and answers 503 BUSY after them", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 15, 12) });
  for (let i = 0; i < 300; i++) await image(`${IMAGE_URL}&g=${i}`, `192.0.2.${i % 200}`);
  const busy = await image(`${IMAGE_URL}&g=300`, "192.0.2.250");
  assert.equal(busy.status, 503);
  assert.equal(await codeOf(busy), "BUSY");
  assert.equal(calls.length, 300);
});

test("news-image refuses a cross-site request with 403 FORBIDDEN before any request", async () => {
  const res = await image(IMAGE_URL, "203.0.113.41", { "sec-fetch-site": "cross-site" });
  assert.equal(res.status, 403);
  assert.equal(await codeOf(res), "FORBIDDEN");
  assert.equal(calls.length, 0);
});

test("shareImageOf reads og:image, then twitter:image, in any attribute order, and resolves it against the page", () => {
  const page = "https://www.reuters.com/business/a";
  assert.equal(shareImageOf('<meta property="og:image" content="https://cdn.reuters.com/x.jpg?a=1&amp;b=2">', page), "https://cdn.reuters.com/x.jpg?a=1&b=2");
  assert.equal(shareImageOf("<meta content='/img/y.png' name='twitter:image'>", page), "https://www.reuters.com/img/y.png");
  assert.equal(shareImageOf('<meta name="twitter:image" content="https://a.com/t.jpg"><meta property="og:image" content="https://a.com/o.jpg">', page), "https://a.com/o.jpg");
  assert.equal(shareImageOf('<meta property="og:image" content="http://a.com/o.jpg">', page), null);
  assert.equal(shareImageOf('<meta property="og:image" content="https://10.0.0.1/o.jpg">', page), null);
  assert.equal(shareImageOf("<title>No image</title>", page), null);
});

test("pageImage reads only an html answer and gives null for any failure", async () => {
  const html = (body: string, type = "text/html; charset=utf-8") => async () => new Response(body, { headers: { "content-type": type } });
  assert.equal(await pageImage("https://a.com/p", html('<head><meta property="og:image" content="https://a.com/o.jpg"></head>')), "https://a.com/o.jpg");
  assert.equal(await pageImage("https://a.com/p", html('<meta property="og:image" content="https://a.com/o.jpg">', "application/json")), null);
  assert.equal(await pageImage("https://a.com/p", async () => new Response("", { status: 404 })), null);
  assert.equal(await pageImage("https://a.com/p", async () => Promise.reject(new Error("down"))), null);
  assert.equal(await pageImage("http://a.com/p", html('<meta property="og:image" content="https://a.com/o.jpg">')), null);
});

test("news-image serves a page image only after a news answer allowed it", async () => {
  clearNewsImages();
  const url = "https://cdn.reuters.com/o.jpg";
  const jpeg = async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]), { headers: { "content-type": "image/jpeg" } });
  await assert.rejects(getNewsImage(url, { fetch: jpeg }), { code: "INVALID_INPUT" });
  allowPageImage(url);
  assert.equal((await getNewsImage(url, { fetch: jpeg })).type, "image/jpeg");
  allowPageImage("https://127.0.0.1/o.jpg");
  await assert.rejects(getNewsImage("https://127.0.0.1/o.jpg", { fetch: jpeg }), { code: "INVALID_INPUT" });
  clearNewsImages();
});
