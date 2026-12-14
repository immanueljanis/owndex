import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { clearRateLimits, enforceBudget } from "./rate-limit.ts";
import { cleanText, spendAiBudget } from "./claude.ts";

const DAY_MS = 86_400_000;
const savedCaps = { TEST_ROUTE_CAP: process.env.TEST_ROUTE_CAP, AI_DAILY_CAP: process.env.AI_DAILY_CAP };

beforeEach(() => {
  delete process.env.TEST_ROUTE_CAP;
  delete process.env.AI_DAILY_CAP;
  clearRateLimits();
});

after(() => {
  for (const [name, value] of Object.entries(savedCaps)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  clearRateLimits();
});

test("cleanText turns a run of control or line break characters into one space", () => {
  assert.equal(cleanText("a\nb", 100), "a b");
  assert.equal(cleanText("a\r\n\r\nb\tc", 100), "a b c");
  assert.equal(cleanText("one two three\u0007four", 100), "one two three four");
  assert.equal(cleanText("a\u0000\u0001\u001f\u007f\u009fb", 100), "a b");
});

test("cleanText removes format characters without leaving a space", () => {
  assert.equal(cleanText("‮Coca​-Cola­⁦", 100), "Coca-Cola");
  assert.equal(cleanText("a\n​\nb", 100), "a b");
});

test("cleanText collapses every whitespace run into one space", () => {
  assert.equal(cleanText("a  b", 100), "a b");
  assert.equal(cleanText("one\u2028 line", 100), "one line");
  assert.equal(cleanText("a \n \t\u00a0 b\u2003c", 100), "a b c");
  assert.equal(cleanText("a \u200b b", 100), "a b");
});

test("cleanText removes the whole Unicode tag block", () => {
  const tags = Array.from({ length: 0x80 }, (_, i) => String.fromCodePoint(0xe0000 + i)).join("");
  assert.equal(cleanText(`ig${tags}nore`, 100), "ignore");
});

test("cleanText trims and cuts by code points", () => {
  assert.equal(cleanText(" \n\t​  ", 100), "");
  assert.equal(cleanText("  hello \n", 100), "hello");
  const cut = cleanText(`${"x".repeat(4)}\u{1F600}tail`, 5);
  assert.equal(cut, `xxxx\u{1F600}`);
  assert.ok(cut.isWellFormed());
});

test("spendAiBudget spends the route unit first, then one ai unit", async () => {
  process.env.TEST_ROUTE_CAP = "2";
  process.env.AI_DAILY_CAP = "3";
  await spendAiBudget("test-route", "TEST_ROUTE_CAP", 9);
  await spendAiBudget("test-route", "TEST_ROUTE_CAP", 9);
  await assert.rejects(spendAiBudget("test-route", "TEST_ROUTE_CAP", 9), { code: "BUSY" });
  await assert.doesNotReject(enforceBudget("ai", 3, DAY_MS));
  await assert.rejects(enforceBudget("ai", 3, DAY_MS), { code: "BUSY" });
});

test("spendAiBudget with a used-up route budget spends no ai unit", async () => {
  process.env.TEST_ROUTE_CAP = "1";
  process.env.AI_DAILY_CAP = "2";
  await spendAiBudget("test-route", "TEST_ROUTE_CAP", 9);
  await assert.rejects(spendAiBudget("test-route", "TEST_ROUTE_CAP", 9), { code: "BUSY" });
  await assert.doesNotReject(enforceBudget("ai", 2, DAY_MS));
  await assert.rejects(enforceBudget("ai", 2, DAY_MS), { code: "BUSY" });
});

test("spendAiBudget throws BUSY when the ai budget is used up, after it spent the route unit", async () => {
  process.env.TEST_ROUTE_CAP = "5";
  process.env.AI_DAILY_CAP = "1";
  await spendAiBudget("test-route", "TEST_ROUTE_CAP", 9);
  await assert.rejects(spendAiBudget("test-route", "TEST_ROUTE_CAP", 9), { code: "BUSY" });
  for (let i = 0; i < 3; i++) await assert.doesNotReject(enforceBudget("test-route", 5, DAY_MS));
  await assert.rejects(enforceBudget("test-route", 5, DAY_MS), { code: "BUSY" });
});

test("spendAiBudget uses the default route cap and the default ai cap of 2000 when the variables are unset", async () => {
  await spendAiBudget("test-route", "TEST_ROUTE_CAP", 1);
  await assert.rejects(spendAiBudget("test-route", "TEST_ROUTE_CAP", 1), { code: "BUSY" });
  for (let i = 0; i < 1999; i++) await assert.doesNotReject(enforceBudget("ai", 2000, DAY_MS));
  await assert.rejects(enforceBudget("ai", 2000, DAY_MS), { code: "BUSY" });
});

test("spendAiBudget without a route spends only the ai unit", async () => {
  process.env.AI_DAILY_CAP = "2";
  await spendAiBudget();
  await spendAiBudget();
  await assert.rejects(spendAiBudget(), { code: "BUSY" });
});
