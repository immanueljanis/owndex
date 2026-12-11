import { test } from "node:test";
import assert from "node:assert/strict";
import { AppError } from "./http.ts";
import { clientIp, enforceRateLimit, rateLimit, rateLimitSize } from "./rate-limit.ts";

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
