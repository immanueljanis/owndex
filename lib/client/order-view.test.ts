import assert from "node:assert/strict";
import { test } from "node:test";
import type { Holding } from "../wallet.ts";
import { checkAmount, cleanAmount, holdingFor, sellPlan } from "./order-view.ts";

function holding(over: Partial<Holding> = {}): Holding {
  return {
    mint: "m",
    rwaId: "coca-cola",
    coinId: "c",
    symbol: "KO",
    name: "Coca-Cola",
    uiAmount: 0.05,
    rawAmount: "5000000",
    decimals: 8,
    shares: 0.05,
    valueUsd: 4.8,
    pnlUsd: null,
    ...over,
  };
}
test("the amount box keeps digits and one dot with 2 decimals", () => {
  assert.equal(cleanAmount("abc5.678"), "5.67");
  assert.equal(cleanAmount("1,000"), "1000");
  assert.equal(cleanAmount("1.2.3"), "1.23");
  assert.equal(cleanAmount("12345678"), "123456");
  assert.equal(cleanAmount("-5"), "5");
  assert.equal(cleanAmount(""), "");
});

test("amount check: $1 to $10,000 is valid and anything else has a message or none", () => {
  assert.deepEqual(checkAmount("5"), { usd: 5, message: null });
  assert.deepEqual(checkAmount("1"), { usd: 1, message: null });
  assert.deepEqual(checkAmount("10000"), { usd: 10000, message: null });
  assert.deepEqual(checkAmount("12.5"), { usd: 12.5, message: null });
  assert.deepEqual(checkAmount("5."), { usd: 5, message: null });
  assert.deepEqual(checkAmount("0.99"), { usd: null, message: "The smallest amount is $1." });
  assert.deepEqual(checkAmount("0"), { usd: null, message: "The smallest amount is $1." });
  assert.deepEqual(checkAmount("10000.01"), { usd: null, message: "The most you can buy at once is $10,000." });
  assert.deepEqual(checkAmount(""), { usd: null, message: null });
  assert.deepEqual(checkAmount("."), { usd: null, message: null });
  assert.deepEqual(checkAmount("1.234"), { usd: null, message: null });
});

test("a holding of this brand is found and an empty or other holding is not", () => {
  const wallet = { holdings: [holding({ rwaId: "apple" }), holding(), holding({ rwaId: "nvidia", uiAmount: 0 })] };
  assert.equal(holdingFor(wallet, "coca-cola")?.rwaId, "coca-cola");
  assert.equal(holdingFor(wallet, "nvidia"), null);
  assert.equal(holdingFor(wallet, "meta"), null);
  assert.equal(holdingFor(null, "coca-cola"), null);
});

test("sell plan: a part of the holding is a part of its value and shares", () => {
  const plan = sellPlan(holding({ valueUsd: 8, shares: 0.08 }), 0.5);
  assert.deepEqual(plan, { valueUsd: 4, shares: 0.04, tooSmall: false });
});

test("sell plan: a part under $1 is too small, selling all of it never is", () => {
  assert.equal(sellPlan(holding({ valueUsd: 3 }), 0.25).tooSmall, true);
  assert.equal(sellPlan(holding({ valueUsd: 0.5 }), 1).tooSmall, false);
});

test("sell plan: a holding with no price or no share count gives nulls, never NaN", () => {
  assert.deepEqual(sellPlan(holding({ valueUsd: null, shares: null }), 0.5), { valueUsd: null, shares: null, tooSmall: false });
});
