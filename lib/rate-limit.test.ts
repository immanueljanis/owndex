import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { AppError, toResponse } from "./http.ts";
import { clientIp, enforceBudget, enforceRateLimit, rateLimit, rateLimitSize } from "./rate-limit.ts";

test("rateLimit allows the limit and blocks the next call", () => {
  const results = [0, 1, 2, 3].map((i) => rateLimit("allow", 3, 1000, 100 + i));
  assert.deepEqual(results, [true, true, true, false]);
});

test("rateLimit opens a new window after windowMs", () => {
  assert.equal(rateLimit("window", 1, 1000, 0), true);
  assert.equal(rateLimit("window", 1, 1000, 999), false);
  assert.equal(rateLimit("window", 1, 1000, 1000), true);
  assert.equal(rateLimit("window", 1, 1000, 1500), false);
});

test("rateLimit keeps keys apart", () => {
  assert.equal(rateLimit("a", 1, 1000, 0), true);
  assert.equal(rateLimit("a", 1, 1000, 1), false);
  assert.equal(rateLimit("b", 1, 1000, 1), true);
});

test("rateLimit removes expired keys once the map holds more than 10000", () => {
  for (let i = 0; i < 10001; i++) rateLimit(`flood-${i}`, 1, 1000, 0);
  assert.ok(rateLimitSize() > 10000);
  assert.equal(rateLimit("fresh", 1, 1000, 5000), true);
  assert.equal(rateLimitSize(), 1);
  assert.equal(rateLimit("fresh", 1, 1000, 5001), false);
});

test("rateLimit keeps live keys when it prunes", () => {
  rateLimit("live", 1, 100000, 0);
  for (let i = 0; i < 10001; i++) rateLimit(`stale-${i}`, 1, 1000, 0);
  rateLimit("trigger", 1, 1000, 5000);
  assert.equal(rateLimit("live", 1, 100000, 5001), false);
});

test("clientIp reads the last forwarded address added by the proxy", () => {
  const forwarded = new Request("http://x", { headers: { "x-forwarded-for": "1.2.3.4, 10.0.0.1" } });
  assert.equal(clientIp(forwarded), "10.0.0.1");
});

test("clientIp ignores a forged first entry", () => {
  const honest = new Request("http://x", { headers: { "x-forwarded-for": "10.0.0.1" } });
  const forged = new Request("http://x", { headers: { "x-forwarded-for": "6.6.6.6, 7.7.7.7, 10.0.0.1" } });
  assert.equal(clientIp(forged), clientIp(honest));
});

test("clientIp falls back to x-real-ip, then to local", () => {
  const real = new Request("http://x", { headers: { "x-real-ip": "9.9.9.9" } });
  const emptyForwarded = new Request("http://x", { headers: { "x-forwarded-for": "", "x-real-ip": "9.9.9.9" } });
  assert.equal(clientIp(real), "9.9.9.9");
  assert.equal(clientIp(emptyForwarded), "9.9.9.9");
  assert.equal(clientIp(new Request("http://x")), "local");
});

function requestFrom(ip: string): Request {
  return new Request("http://x", { headers: { "x-forwarded-for": ip } });
}

function isRateLimited(err: unknown): boolean {
  return err instanceof AppError && err.code === "RATE_LIMITED" && err.message === "Too many requests";
}

test("enforceRateLimit allows 120 calls per minute for one route and address, then throws RATE_LIMITED", () => {
  const req = requestFrom("10.1.1.1");
  for (let i = 0; i < 120; i++) enforceRateLimit(req, "enforce-a");
  assert.throws(() => enforceRateLimit(req, "enforce-a"), isRateLimited);
});

test("enforceRateLimit keeps addresses and routes apart", () => {
  const first = requestFrom("10.2.2.2");
  for (let i = 0; i < 120; i++) enforceRateLimit(first, "enforce-b");
  assert.throws(() => enforceRateLimit(first, "enforce-b"), isRateLimited);
  assert.doesNotThrow(() => enforceRateLimit(requestFrom("10.3.3.3"), "enforce-b"));
  assert.doesNotThrow(() => enforceRateLimit(first, "enforce-c"));
});

function setAppOrigin(t: TestContext, value: string | undefined): void {
  const saved = process.env.APP_ORIGIN;
  t.after(() => {
    if (saved === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = saved;
  });
  if (value === undefined) delete process.env.APP_ORIGIN;
  else process.env.APP_ORIGIN = value;
}

const MIDDLE_OF_A_MINUTE = Date.UTC(2026, 11, 11, 12, 0, 30);

function freezeTime(t: TestContext, now = MIDDLE_OF_A_MINUTE): void {
  t.mock.timers.enable({ apis: ["Date"], now });
}

function isForbidden(err: unknown): boolean {
  return err instanceof AppError && err.code === "FORBIDDEN" && toResponse(err).status === 403;
}

function isBusy(err: unknown): boolean {
  return err instanceof AppError && err.code === "BUSY" && toResponse(err).status === 503;
}

test("enforceRateLimit rejects a cross-site browser request", (t) => {
  setAppOrigin(t, undefined);
  const req = new Request("http://x", { headers: { "x-forwarded-for": "10.4.4.4", "sec-fetch-site": "cross-site" } });
  assert.throws(() => enforceRateLimit(req, "cross-a"), isForbidden);
});

test("enforceRateLimit rejects a foreign Origin when APP_ORIGIN is set", (t) => {
  setAppOrigin(t, "https://owndex.app");
  for (const origin of ["https://evil.example", "null", "http://owndex.app", "https://owndex.app.evil.example", "not a url", ""]) {
    const req = new Request("http://x", { headers: { "x-forwarded-for": "10.5.5.5", origin } });
    assert.throws(() => enforceRateLimit(req, "cross-b"), isForbidden, origin);
  }
});

test("enforceRateLimit allows same-origin and header-less requests", (t) => {
  setAppOrigin(t, "https://owndex.app");
  const same = new Request("http://x", {
    headers: { "x-forwarded-for": "10.6.6.6", "sec-fetch-site": "same-origin", origin: "https://owndex.app" },
  });
  const bare = new Request("http://x", { headers: { "x-forwarded-for": "10.6.6.7" } });
  assert.doesNotThrow(() => enforceRateLimit(same, "cross-c"));
  assert.doesNotThrow(() => enforceRateLimit(bare, "cross-c"));
});

test("enforceRateLimit compares origins by their parsed form", (t) => {
  setAppOrigin(t, "https://Owndex.App/");
  for (const origin of ["https://owndex.app", "HTTPS://OWNDEX.APP", "https://owndex.app:443"]) {
    const req = new Request("http://x", { headers: { "x-forwarded-for": "10.6.6.8", origin } });
    assert.doesNotThrow(() => enforceRateLimit(req, "cross-f"), origin);
  }
});

test("enforceRateLimit refuses every browser Origin when APP_ORIGIN is not a valid origin", (t) => {
  setAppOrigin(t, "owndex.app");
  const req = new Request("http://x", { headers: { "x-forwarded-for": "10.6.6.9", origin: "https://owndex.app" } });
  assert.throws(() => enforceRateLimit(req, "cross-g"), isForbidden);
  assert.doesNotThrow(() => enforceRateLimit(new Request("http://x", { headers: { "x-forwarded-for": "10.6.6.9" } }), "cross-g"));
});

test("enforceRateLimit does not check Origin when APP_ORIGIN is unset", (t) => {
  setAppOrigin(t, undefined);
  const req = new Request("http://x", { headers: { "x-forwarded-for": "10.7.7.7", origin: "https://any.example" } });
  assert.doesNotThrow(() => enforceRateLimit(req, "cross-d"));
});

test("enforceRateLimit refuses a cross-site request before it spends the address limit", (t) => {
  setAppOrigin(t, undefined);
  const headers = { "x-forwarded-for": "10.8.8.8" };
  const foreign = new Request("http://x", { headers: { ...headers, "sec-fetch-site": "cross-site" } });
  for (let i = 0; i < 130; i++) assert.throws(() => enforceRateLimit(foreign, "cross-e"), isForbidden);
  assert.doesNotThrow(() => enforceRateLimit(new Request("http://x", { headers }), "cross-e"));
});

test("enforceRateLimit uses the given limit", (t) => {
  setAppOrigin(t, undefined);
  const req = requestFrom("10.9.9.9");
  enforceRateLimit(req, "limit-a", 2);
  enforceRateLimit(req, "limit-a", 2);
  assert.throws(() => enforceRateLimit(req, "limit-a", 2), isRateLimited);
});

test("enforceRateLimit uses the given window", (t) => {
  setAppOrigin(t, undefined);
  freezeTime(t, 0);
  const req = requestFrom("10.9.9.10");
  const hour = 3600000;
  enforceRateLimit(req, "window-a", 1, hour);
  assert.throws(() => enforceRateLimit(req, "window-a", 1, hour), isRateLimited);
  t.mock.timers.setTime(61000);
  assert.throws(() => enforceRateLimit(req, "window-a", 1, hour), isRateLimited);
  t.mock.timers.setTime(hour);
  assert.doesNotThrow(() => enforceRateLimit(req, "window-a", 1, hour));
});

test("enforceBudget throws BUSY after the cap", (t) => {
  freezeTime(t);
  enforceBudget("cap-a", 2, 60000);
  enforceBudget("cap-a", 2, 60000);
  assert.throws(() => enforceBudget("cap-a", 2, 60000), isBusy);
});

test("enforceBudget keeps budgets apart from each other and from route limits", (t) => {
  freezeTime(t);
  enforceBudget("cap-b", 1, 60000);
  assert.throws(() => enforceBudget("cap-b", 1, 60000), isBusy);
  assert.doesNotThrow(() => enforceBudget("cap-c", 1, 60000));
  assert.equal(rateLimit("cap-b:local", 1, 60000, Date.now()), true);
});

test("enforceBudget resets a daily budget at UTC midnight", (t) => {
  const day = 86400000;
  freezeTime(t, Date.UTC(2026, 11, 11, 23, 59, 59));
  enforceBudget("daily", 1, day);
  assert.throws(() => enforceBudget("daily", 1, day), isBusy);
  t.mock.timers.setTime(Date.UTC(2026, 11, 12, 0, 0, 1));
  assert.doesNotThrow(() => enforceBudget("daily", 1, day));
  assert.throws(() => enforceBudget("daily", 1, day), isBusy);
});

test("enforceBudget resets a minute budget at the start of the next minute", (t) => {
  freezeTime(t, Date.UTC(2026, 11, 11, 12, 0, 59));
  enforceBudget("minute", 1, 60000);
  assert.throws(() => enforceBudget("minute", 1, 60000), isBusy);
  t.mock.timers.setTime(Date.UTC(2026, 11, 11, 12, 1, 0));
  assert.doesNotThrow(() => enforceBudget("minute", 1, 60000));
});
