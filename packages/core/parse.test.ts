import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import bs58 from "bs58";
import { SLUG_ID, isRawAmount, isRecord, isSolanaAddress, mapLimited, toNumber, toText } from "./parse.ts";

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
  assert.equal(isSolanaAddress("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"), true);
  assert.equal(isSolanaAddress("abc"), false);
  assert.equal(isSolanaAddress("XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ1"), false);
  assert.equal(isSolanaAddress("1".repeat(44)), false);
  assert.equal(isSolanaAddress(bs58.encode(new Uint8Array(31).fill(7))), false);
  assert.equal(isSolanaAddress(bs58.encode(new Uint8Array(33).fill(7))), false);
  assert.equal(isSolanaAddress("0OIl".repeat(11)), false);
  assert.equal(isSolanaAddress(""), false);
  assert.equal(isSolanaAddress("1".repeat(1000)), false);
  assert.equal(isSolanaAddress(null as unknown as string), false);
});

const DAY_LITERAL = /86_?400_?000|24 \* 60 \* 60 \* 1000/;

test("no source file but parse.ts spells out the length of a day, because DAY_MS is its one definition", () => {
  const root = new URL("../../", import.meta.url);
  const files = ["packages/core", "apps/web"].flatMap((dir) =>
    readdirSync(new URL(`${dir}/`, root), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.includes("__fixtures__"))
      .map((file) => `${dir}/${file.replaceAll("\\", "/")}`),
  );
  assert.ok(files.length > 20);
  const offenders = files.filter((file) => file !== "packages/core/parse.ts" && DAY_LITERAL.test(readFileSync(new URL(file, root), "utf8")));
  assert.deepEqual(offenders, []);
});

test("mapLimited returns the results in the order of the items and runs at most limit calls at once", async () => {
  let running = 0;
  let peak = 0;
  const results = await mapLimited([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4, async (n) => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((resolve) => setTimeout(resolve, 10 - n));
    running--;
    return n * 2;
  });
  assert.deepEqual(results, [2, 4, 6, 8, 10, 12, 14, 16, 18, 20]);
  assert.equal(peak, 4);
});

test("mapLimited handles an empty list, a limit above the item count and a rejection", async () => {
  assert.deepEqual(await mapLimited([], 4, async (n: number) => n), []);
  assert.deepEqual(await mapLimited([1, 2], 10, async (n) => n + 1), [2, 3]);
  await assert.rejects(
    mapLimited([1, 2, 3], 2, async (n) => {
      if (n === 2) throw new Error("boom");
      return n;
    }),
    /boom/,
  );
});

test("isRawAmount accepts a whole token amount from 1 to the u64 maximum, with no leading zero", () => {
  for (const good of ["1", "9", "10", "212543375288", "18446744073709551615"]) assert.equal(isRawAmount(good), true, good);
  const bad = ["0", "00", "01", "007", "-1", "+1", "1.5", "1e3", "0x10", " 1", "1 ", "", "18446744073709551616", "99999999999999999999999", "abc", "١٢"];
  for (const text of bad) assert.equal(isRawAmount(text), false, JSON.stringify(text));
  for (const other of [1, 5n, null, undefined, {}, []]) assert.equal(isRawAmount(other), false);
});

test("mapLimited starts no new call after a call rejects", async () => {
  const started: number[] = [];
  let finishFirst = () => {};
  const first = new Promise<void>((resolve) => (finishFirst = resolve));
  const run = mapLimited([1, 2, 3, 4, 5, 6, 7, 8], 2, async (n) => {
    started.push(n);
    if (n === 1) await first;
    if (n === 2) throw new Error("stop");
    return n;
  });
  await assert.rejects(run, /stop/);
  finishFirst();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, [1, 2]);
});
