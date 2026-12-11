import { test } from "node:test";
import assert from "node:assert/strict";
import { clientIp, rateLimit } from "./rate-limit.ts";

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

test("clientIp reads the first forwarded address", () => {
  const forwarded = new Request("http://x", { headers: { "x-forwarded-for": "1.2.3.4, 10.0.0.1" } });
  assert.equal(clientIp(forwarded), "1.2.3.4");
  assert.equal(clientIp(new Request("http://x")), "local");
});
