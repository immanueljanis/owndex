import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_USD, MIN_USD } from "../jupiter.ts";
import { checkAmount, cleanAmount } from "./order-view.ts";

/** The buy limits that `/api/brand/{id}` sends as `order`: the server constants that `parseUsd` checks. */
const ORDER = { minUsd: MIN_USD, maxUsd: MAX_USD };

test("the amount box keeps digits and one dot with 2 decimals", () => {
  assert.equal(cleanAmount("abc5.678"), "5.67");
  assert.equal(cleanAmount("1,000"), "1000");
  assert.equal(cleanAmount("1.2.3"), "1.23");
  assert.equal(cleanAmount("12345678"), "123456");
  assert.equal(cleanAmount("-5"), "5");
  assert.equal(cleanAmount(""), "");
});

test("amount check with the server limits: $1 to $10,000 is valid and anything else has a message or none", () => {
  const check = (text: string) => checkAmount(text, ORDER);
  assert.deepEqual(check("5"), { usd: 5, message: null });
  assert.deepEqual(check("1"), { usd: 1, message: null });
  assert.deepEqual(check("10000"), { usd: 10000, message: null });
  assert.deepEqual(check("12.5"), { usd: 12.5, message: null });
  assert.deepEqual(check("5."), { usd: 5, message: null });
  assert.deepEqual(check("0.99"), { usd: null, message: "The smallest amount is $1." });
  assert.deepEqual(check("0"), { usd: null, message: "The smallest amount is $1." });
  assert.deepEqual(check("10000.01"), { usd: null, message: "The most you can buy at once is $10,000." });
  assert.deepEqual(check(""), { usd: null, message: null });
  assert.deepEqual(check("."), { usd: null, message: null });
  assert.deepEqual(check("1.234"), { usd: null, message: null });
});

test("amount check follows the limits that the server sends", () => {
  assert.deepEqual(checkAmount("4", { minUsd: 5, maxUsd: 2500 }), { usd: null, message: "The smallest amount is $5." });
  assert.deepEqual(checkAmount("2600", { minUsd: 5, maxUsd: 2500 }), { usd: null, message: "The most you can buy at once is $2,500." });
});
