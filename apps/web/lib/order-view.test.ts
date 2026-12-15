import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_USD, MIN_USD } from "@owndex/core/jupiter.ts";
import { NOT_AN_AMOUNT, TOO_MANY_DECIMALS, checkAmount } from "./order-view.ts";

/** The buy limits that `/api/brand/{id}` sends as `order`: the server constants that `parseUsd` checks. */
const ORDER = { minUsd: MIN_USD, maxUsd: MAX_USD };
const check = (text: string) => checkAmount(text, ORDER);
const refused = (message: string) => ({ usd: null, amount: null, message });
const NONE = { usd: null, amount: null, message: null };

test("amount check with the server limits: $1 to $10,000 is valid and anything else has a message or none", () => {
  assert.deepEqual(check("5"), { usd: 5, amount: "5", message: null });
  assert.deepEqual(check("1"), { usd: 1, amount: "1", message: null });
  assert.deepEqual(check("10000"), { usd: 10000, amount: "10000", message: null });
  assert.deepEqual(check("12.5"), { usd: 12.5, amount: "12.5", message: null });
  assert.deepEqual(check("12.50"), { usd: 12.5, amount: "12.50", message: null });
  assert.deepEqual(check("5."), { usd: 5, amount: "5", message: null });
  assert.deepEqual(check("007"), { usd: 7, amount: "7", message: null });
  assert.deepEqual(check(" 5 "), { usd: 5, amount: "5", message: null });
  assert.deepEqual(check("0.99"), refused("The smallest amount is $1."));
  assert.deepEqual(check("0"), refused("The smallest amount is $1."));
  assert.deepEqual(check("10000.01"), refused("The most you can buy at once is $10,000."));
  assert.deepEqual(check(""), NONE);
  assert.deepEqual(check("."), NONE);
  assert.deepEqual(check(","), NONE);
});

test("one comma is the decimal separator, and text with two separators is refused", () => {
  assert.deepEqual(check("2,5"), { usd: 2.5, amount: "2.5", message: null });
  assert.deepEqual(check("2,50"), { usd: 2.5, amount: "2.50", message: null });
  assert.deepEqual(check("1,000"), refused(TOO_MANY_DECIMALS));
  assert.deepEqual(check("1.000,5"), refused(NOT_AN_AMOUNT));
  assert.deepEqual(check("1.2.3"), refused(NOT_AN_AMOUNT));
  assert.deepEqual(check("1,2,3"), refused(NOT_AN_AMOUNT));
});

test("a sign, an exponent, a letter or a third decimal is refused, never read as another amount", () => {
  for (const text of ["-5", "+5", "1e3", "5e", "abc5", "5$", "$5", "0x10", "1 000", "Infinity", "NaN"]) assert.deepEqual(check(text), refused(NOT_AN_AMOUNT), text);
  assert.deepEqual(check("10000.001"), refused(TOO_MANY_DECIMALS));
  assert.deepEqual(check("5.678"), refused(TOO_MANY_DECIMALS));
});

test("the amount text is the decimal text that the order route accepts", () => {
  const ORDER_TEXT = /^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/;
  for (const text of ["5", "5.", "05.5", "12,50", "1.1", "9999.99"]) {
    const amount = check(text).amount;
    assert.ok(amount !== null && ORDER_TEXT.test(amount), `${text} -> ${amount}`);
  }
});

test("amount check follows the limits that the server sends", () => {
  assert.deepEqual(checkAmount("4", { minUsd: 5, maxUsd: 2500 }), refused("The smallest amount is $5."));
  assert.deepEqual(checkAmount("2600", { minUsd: 5, maxUsd: 2500 }), refused("The most you can buy at once is $2,500."));
});
