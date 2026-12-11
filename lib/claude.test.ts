import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanText } from "./claude.ts";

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
