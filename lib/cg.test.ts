import { after, beforeEach, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { AppError } from "./http.ts";
import { clearCache } from "./cache.ts";
import { cgGet, type Fetch } from "./cg.ts";
import { clearRateLimits } from "./rate-limit.ts";

const savedKey = process.env.COINGECKO_API_KEY;

beforeEach(() => {
  process.env.COINGECKO_API_KEY = "test-key-value";
  delete process.env.CG_MINUTE_CAP;
  delete process.env.CG_DAILY_CAP;
  clearCache();
  clearRateLimits();
});

after(() => {
  delete process.env.CG_MINUTE_CAP;
  delete process.env.CG_DAILY_CAP;
  if (savedKey === undefined) delete process.env.COINGECKO_API_KEY;
  else process.env.COINGECKO_API_KEY = savedKey;
});

const MIDDLE_OF_A_MINUTE = Date.UTC(2026, 11, 11, 12, 0, 30);

function freezeTime(t: TestContext): void {
  t.mock.timers.enable({ apis: ["Date"], now: MIDDLE_OF_A_MINUTE });
}

function fakeFetch(handler: (url: string) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const impl: Fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return handler(String(input));
  };
  return { impl, calls };
}

function isAppError(code: string, message: RegExp) {
  return (err: unknown) => err instanceof AppError && err.code === code && message.test(err.message);
}

test("cgGet uses the pro base url and key header", async () => {
  const { impl, calls } = fakeFetch(() => Response.json({ ok: true }));
  const body = await cgGet<{ ok: boolean }>("/rwas/list", { page: 2, tokens: true }, { fetch: impl });
  assert.deepEqual(body, { ok: true });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith("https://pro-api.coingecko.com/api/v3/rwas/list"));
  assert.match(calls[0].url, /[?&]page=2(&|$)/);
  assert.match(calls[0].url, /[?&]tokens=true(&|$)/);
  assert.doesNotMatch(calls[0].url, /test-key-value/);
  const headers = calls[0].init?.headers as Record<string, string>;
  assert.equal(headers["x-cg-pro-api-key"], "test-key-value");
});

test("cgGet always sends a query string, because a bare path gets a 404", async () => {
  const { impl, calls } = fakeFetch(() => Response.json([]));
  await cgGet("/rwas/list", undefined, { fetch: impl });
  assert.equal(calls[0].url, "https://pro-api.coingecko.com/api/v3/rwas/list?");
});

test("cgGet maps 404 to NOT_FOUND", async () => {
  const { impl } = fakeFetch(() => Response.json({ error: "secret upstream body" }, { status: 404 }));
  await assert.rejects(
    cgGet("/rwas/nope", { tokens: true }, { fetch: impl }),
    (err) => {
      assert.ok(isAppError("NOT_FOUND", /\(404\)/)(err));
      assert.doesNotMatch((err as Error).message, /secret upstream body|pro-api|nope|tokens/);
      return true;
    },
  );
});

test("cgGet maps 429 and 500 to UPSTREAM_ERROR", async () => {
  for (const status of [429, 500]) {
    const { impl } = fakeFetch(() => Response.json({ error: "secret upstream body" }, { status }));
    await assert.rejects(
      cgGet("/rwas/list", {}, { fetch: impl }),
      (err) => {
        assert.ok(isAppError("UPSTREAM_ERROR", new RegExp(`\\(${status}\\)`))(err));
        assert.doesNotMatch((err as Error).message, /secret upstream body|pro-api/);
        return true;
      },
    );
  }
});

test("cgGet maps a network failure to UPSTREAM_ERROR", async () => {
  const impl: Fetch = async () => {
    throw new TypeError("connect ECONNREFUSED 10.0.0.1:443");
  };
  await assert.rejects(
    cgGet("/rwas/list", {}, { fetch: impl }),
    (err) => {
      assert.ok(isAppError("UPSTREAM_ERROR", /request failed/)(err));
      assert.doesNotMatch((err as Error).message, /ECONNREFUSED|10\.0\.0\.1/);
      return true;
    },
  );
});

test("cgGet maps a body that is not JSON to UPSTREAM_ERROR", async () => {
  const { impl } = fakeFetch(() => new Response("<html>gateway</html>", { status: 200 }));
  await assert.rejects(cgGet("/rwas/list", {}, { fetch: impl }), isAppError("UPSTREAM_ERROR", /not valid JSON/));
});

test("cgGet fails with CONFIG_MISSING before any request when the key is unset", async () => {
  delete process.env.COINGECKO_API_KEY;
  const { impl, calls } = fakeFetch(() => Response.json({}));
  await assert.rejects(cgGet("/rwas/list", {}, { fetch: impl }), isAppError("CONFIG_MISSING", /COINGECKO_API_KEY/));
  assert.equal(calls.length, 0);
});

test("cgGet caches by full url only when ttlMs is set", async () => {
  const { impl, calls } = fakeFetch(() => Response.json({ n: 1 }));
  await cgGet("/a", { x: 1 }, { fetch: impl, ttlMs: 60000 });
  await cgGet("/a", { x: 1 }, { fetch: impl, ttlMs: 60000 });
  assert.equal(calls.length, 1);
  await cgGet("/a", { x: 2 }, { fetch: impl, ttlMs: 60000 });
  assert.equal(calls.length, 2);
  await cgGet("/b", {}, { fetch: impl });
  await cgGet("/b", {}, { fetch: impl });
  assert.equal(calls.length, 4);
});

test("cgGet stops at the CoinGecko budget", async (t) => {
  freezeTime(t);
  process.env.CG_MINUTE_CAP = "2";
  const { impl, calls } = fakeFetch(() => Response.json({ ok: true }));
  await cgGet("/a", { n: 1 }, { fetch: impl });
  await cgGet("/a", { n: 2 }, { fetch: impl });
  await assert.rejects(cgGet("/a", { n: 3 }, { fetch: impl }), isAppError("BUSY", /busy/i));
  assert.equal(calls.length, 2);
});

test("cgGet spends the budget once for a cached url and not at all for a hit", async (t) => {
  freezeTime(t);
  process.env.CG_MINUTE_CAP = "2";
  const { impl, calls } = fakeFetch(() => Response.json({ ok: true }));
  for (let i = 0; i < 5; i++) await cgGet("/a", { n: 1 }, { fetch: impl, ttlMs: 60000 });
  await cgGet("/a", { n: 2 }, { fetch: impl, ttlMs: 60000 });
  assert.equal(calls.length, 2);
  await assert.rejects(cgGet("/a", { n: 3 }, { fetch: impl, ttlMs: 60000 }), isAppError("BUSY", /busy/i));
  await cgGet("/a", { n: 1 }, { fetch: impl, ttlMs: 60000 });
  assert.equal(calls.length, 2);
});

test("cgGet allows 400 upstream calls a minute by default", async (t) => {
  freezeTime(t);
  const { impl, calls } = fakeFetch(() => Response.json({ ok: true }));
  for (let i = 0; i < 400; i++) await cgGet("/a", { n: i }, { fetch: impl });
  await assert.rejects(cgGet("/a", { n: 400 }, { fetch: impl }), isAppError("BUSY", /busy/i));
  assert.equal(calls.length, 400);
});

test("concurrent callers that share one cgGet load spend the budget once", async (t) => {
  freezeTime(t);
  process.env.CG_MINUTE_CAP = "2";
  const { impl, calls } = fakeFetch(() => Response.json({ ok: true }));
  const opts = { fetch: impl, ttlMs: 60000 };
  const results = await Promise.all(Array.from({ length: 5 }, () => cgGet("/a", { n: 1 }, opts)));
  assert.deepEqual(results, Array(5).fill({ ok: true }));
  assert.equal(calls.length, 1);
  await cgGet("/a", { n: 2 }, opts);
  assert.equal(calls.length, 2);
  await assert.rejects(cgGet("/a", { n: 3 }, opts), isAppError("BUSY", /busy/i));
  assert.equal(calls.length, 2);
});

test("a BUSY rejection is not cached, so the same call works in the next window", async (t) => {
  freezeTime(t);
  process.env.CG_MINUTE_CAP = "1";
  const { impl, calls } = fakeFetch(() => Response.json({ ok: true }));
  const opts = { fetch: impl, ttlMs: 600000 };
  await cgGet("/a", { n: 1 }, opts);
  await assert.rejects(cgGet("/a", { n: 2 }, opts), isAppError("BUSY", /busy/i));
  assert.equal(calls.length, 1);
  t.mock.timers.setTime(MIDDLE_OF_A_MINUTE + 60000);
  assert.deepEqual(await cgGet("/a", { n: 2 }, opts), { ok: true });
  assert.equal(calls.length, 2);
});

test("cgGet stops at the daily CoinGecko budget and starts again the next UTC day", async (t) => {
  freezeTime(t);
  process.env.CG_DAILY_CAP = "3";
  const { impl, calls } = fakeFetch(() => Response.json({ ok: true }));
  for (let i = 0; i < 3; i++) await cgGet("/a", { n: i }, { fetch: impl });
  await assert.rejects(cgGet("/a", { n: 3 }, { fetch: impl }), isAppError("BUSY", /busy/i));
  assert.equal(calls.length, 3);
  t.mock.timers.setTime(MIDDLE_OF_A_MINUTE + 60000);
  await assert.rejects(cgGet("/a", { n: 4 }, { fetch: impl }), isAppError("BUSY", /busy/i));
  assert.equal(calls.length, 3);
  t.mock.timers.setTime(Date.UTC(2026, 11, 12, 0, 0, 1));
  assert.deepEqual(await cgGet("/a", { n: 5 }, { fetch: impl }), { ok: true });
  assert.equal(calls.length, 4);
});

test("cgGet allows 15000 upstream calls a day by default", async (t) => {
  freezeTime(t);
  process.env.CG_MINUTE_CAP = "20000";
  const { impl, calls } = fakeFetch(() => Response.json({ ok: true }));
  for (let i = 0; i < 15000; i++) await cgGet("/a", { n: i }, { fetch: impl });
  await assert.rejects(cgGet("/a", { n: 15000 }, { fetch: impl }), isAppError("BUSY", /busy/i));
  assert.equal(calls.length, 15000);
});

test("a call that the minute budget refuses spends no unit of the daily budget", async (t) => {
  freezeTime(t);
  process.env.CG_MINUTE_CAP = "1";
  process.env.CG_DAILY_CAP = "3";
  const { impl, calls } = fakeFetch(() => Response.json({ ok: true }));
  await cgGet("/a", { n: 1 }, { fetch: impl });
  for (let i = 0; i < 5; i++) await assert.rejects(cgGet("/a", { n: 100 + i }, { fetch: impl }), isAppError("BUSY", /busy/i));
  t.mock.timers.setTime(MIDDLE_OF_A_MINUTE + 60000);
  await cgGet("/a", { n: 2 }, { fetch: impl });
  t.mock.timers.setTime(MIDDLE_OF_A_MINUTE + 120000);
  await cgGet("/a", { n: 3 }, { fetch: impl });
  assert.equal(calls.length, 3);
  t.mock.timers.setTime(MIDDLE_OF_A_MINUTE + 180000);
  await assert.rejects(cgGet("/a", { n: 4 }, { fetch: impl }), isAppError("BUSY", /busy/i));
  assert.equal(calls.length, 3);
});

test("cgGet with ttlMs keeps an UPSTREAM_ERROR for 10 seconds, and sends and spends nothing for a repeat call", async (t) => {
  freezeTime(t);
  process.env.CG_DAILY_CAP = "2";
  const { impl, calls } = fakeFetch(() => Response.json({ error: "secret upstream body" }, { status: 500 }));
  const opts = { fetch: impl, ttlMs: 600000 };
  for (let i = 0; i < 5; i++) await assert.rejects(cgGet("/a", { n: 1 }, opts), isAppError("UPSTREAM_ERROR", /\(500\)/));
  assert.equal(calls.length, 1);
  t.mock.timers.setTime(MIDDLE_OF_A_MINUTE + 9999);
  await assert.rejects(cgGet("/a", { n: 1 }, opts), isAppError("UPSTREAM_ERROR", /\(500\)/));
  assert.equal(calls.length, 1);
  t.mock.timers.setTime(MIDDLE_OF_A_MINUTE + 10001);
  await assert.rejects(cgGet("/a", { n: 1 }, opts), isAppError("UPSTREAM_ERROR", /\(500\)/));
  assert.equal(calls.length, 2);
});

test("cgGet with ttlMs keeps a NOT_FOUND for 10 seconds", async (t) => {
  freezeTime(t);
  const { impl, calls } = fakeFetch(() => Response.json({}, { status: 404 }));
  const opts = { fetch: impl, ttlMs: 600000 };
  for (let i = 0; i < 3; i++) await assert.rejects(cgGet("/gone", {}, opts), isAppError("NOT_FOUND", /\(404\)/));
  assert.equal(calls.length, 1);
  t.mock.timers.setTime(MIDDLE_OF_A_MINUTE + 10001);
  await assert.rejects(cgGet("/gone", {}, opts), isAppError("NOT_FOUND", /\(404\)/));
  assert.equal(calls.length, 2);
});

test("cgGet with ttlMs keeps a network failure and a body that is not JSON for 10 seconds", async (t) => {
  freezeTime(t);
  let mode: "network" | "html" = "network";
  const calls: string[] = [];
  const impl: Fetch = async (input) => {
    calls.push(String(input));
    if (mode === "network") throw new TypeError("connect ECONNREFUSED 10.0.0.1:443");
    return new Response("<html>gateway</html>", { status: 200 });
  };
  const opts = { fetch: impl, ttlMs: 600000 };
  await assert.rejects(cgGet("/n", {}, opts), isAppError("UPSTREAM_ERROR", /request failed/));
  await assert.rejects(cgGet("/n", {}, opts), isAppError("UPSTREAM_ERROR", /request failed/));
  mode = "html";
  await assert.rejects(cgGet("/h", {}, opts), isAppError("UPSTREAM_ERROR", /not valid JSON/));
  await assert.rejects(cgGet("/h", {}, opts), isAppError("UPSTREAM_ERROR", /not valid JSON/));
  assert.equal(calls.length, 2);
});

test("cgGet with ttlMs caches a good answer for ttlMs after a failure has passed", async (t) => {
  freezeTime(t);
  let status = 500;
  const { impl, calls } = fakeFetch(() => (status === 200 ? Response.json({ ok: true }) : Response.json({}, { status })));
  const opts = { fetch: impl, ttlMs: 60000 };
  await assert.rejects(cgGet("/a", {}, opts), isAppError("UPSTREAM_ERROR", /\(500\)/));
  status = 200;
  t.mock.timers.setTime(MIDDLE_OF_A_MINUTE + 10001);
  assert.deepEqual(await cgGet("/a", {}, opts), { ok: true });
  t.mock.timers.setTime(MIDDLE_OF_A_MINUTE + 10001 + 59000);
  assert.deepEqual(await cgGet("/a", {}, opts), { ok: true });
  assert.equal(calls.length, 2);
});

test("cgGet without ttlMs never keeps a failure", async (t) => {
  freezeTime(t);
  const { impl, calls } = fakeFetch(() => Response.json({}, { status: 500 }));
  for (let i = 0; i < 3; i++) await assert.rejects(cgGet("/a", {}, { fetch: impl }), isAppError("UPSTREAM_ERROR", /\(500\)/));
  assert.equal(calls.length, 3);
});

test("callers that share one failing cgGet load get one request and the same failure", async (t) => {
  freezeTime(t);
  const { impl, calls } = fakeFetch(() => Response.json({}, { status: 502 }));
  const opts = { fetch: impl, ttlMs: 600000 };
  const results = await Promise.allSettled(Array.from({ length: 4 }, () => cgGet("/a", {}, opts)));
  assert.equal(calls.length, 1);
  for (const result of results) assert.ok(result.status === "rejected" && isAppError("UPSTREAM_ERROR", /\(502\)/)(result.reason));
});

test("a BUSY answer is never kept as a failure, so the next call in the next minute sends", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 11, 12, 0, 55) });
  process.env.CG_MINUTE_CAP = "1";
  const { impl, calls } = fakeFetch(() => Response.json({}, { status: 500 }));
  const opts = { fetch: impl, ttlMs: 600000 };
  await assert.rejects(cgGet("/a", { n: 1 }, opts), isAppError("UPSTREAM_ERROR", /\(500\)/));
  await assert.rejects(cgGet("/a", { n: 2 }, opts), isAppError("BUSY", /busy/i));
  t.mock.timers.setTime(Date.UTC(2026, 11, 11, 12, 1, 0));
  await assert.rejects(cgGet("/a", { n: 2 }, opts), isAppError("UPSTREAM_ERROR", /\(500\)/));
  assert.equal(calls.length, 2);
});
