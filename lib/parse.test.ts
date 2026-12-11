import { test } from "node:test";
import assert from "node:assert/strict";
import bs58 from "bs58";
import { DAY_MS, SLUG_ID, isRecord, isSolanaAddress, toNumber, toText } from "./parse.ts";

test("isRecord accepts a plain object only", () => {
  assert.equal(isRecord({}), true);
  assert.equal(isRecord({ a: 1 }), true);
  for (const other of [null, undefined, [], [1], "x", 1, true]) assert.equal(isRecord(other), false);
});

test("toText keeps a non-empty string and gives null for anything else", () => {
  assert.equal(toText("a"), "a");
  for (const other of ["", null, undefined, 1, {}, []]) assert.equal(toText(other), null);
});

test("toNumber reads a number or a numeric string and gives null for anything else", () => {
  assert.equal(toNumber(5), 5);
  assert.equal(toNumber("2125.43375288"), 2125.43375288);
  assert.equal(toNumber("-1.5"), -1.5);
  for (const other of ["", "abc", null, undefined, NaN, Infinity, "Infinity", {}, [], true]) assert.equal(toNumber(other), null);
});

test("SLUG_ID accepts 1 to 100 of a-z, 0-9 and dash", () => {
  assert.equal(SLUG_ID.test("coca-cola"), true);
  assert.equal(SLUG_ID.test("a".repeat(100)), true);
  for (const bad of ["", "a".repeat(101), "Coca", "a/b", "a b", "a_b", "a\n"]) assert.equal(SLUG_ID.test(bad), false);
});

test("isSolanaAddress needs base58 text that decodes to exactly 32 bytes", () => {
  assert.equal(isSolanaAddress("XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ"), true);
  assert.equal(isSolanaAddress("11111111111111111111111111111111"), true);
  assert.equal(isSolanaAddress("1".repeat(44)), false);
  assert.equal(isSolanaAddress(bs58.encode(new Uint8Array(31).fill(7))), false);
  assert.equal(isSolanaAddress(bs58.encode(new Uint8Array(33).fill(7))), false);
  assert.equal(isSolanaAddress("0OIl".repeat(11)), false);
  assert.equal(isSolanaAddress(""), false);
  assert.equal(isSolanaAddress("1".repeat(1000)), false);
  assert.equal(isSolanaAddress(null as unknown as string), false);
});

test("DAY_MS is one day in milliseconds", () => {
  assert.equal(DAY_MS, 86_400_000);
});
