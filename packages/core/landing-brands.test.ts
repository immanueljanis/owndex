import assert from "node:assert/strict";
import { test } from "node:test";
import { logoSrc, markSrc } from "./landing-brands.ts";

test("a logo comes through the logo route, in a given color when there is one", () => {
  assert.equal(logoSrc("apple"), "/api/logo/apple");
  assert.equal(logoSrc("cocacola", "ffffff"), "/api/logo/cocacola?color=ffffff");
});

test("a multicolor mark comes from the official artwork, not the flat Simple Icons version", () => {
  assert.equal(markSrc("google"), "/logos/google.svg");
  assert.equal(markSrc("mastercard"), "/logos/mastercard.svg");
});

test("the white Sony wordmark is drawn in its official black", () => {
  assert.equal(markSrc("sony"), "/api/logo/sony?color=000000");
});

test("any other mark is the Simple Icons logo in its own color", () => {
  assert.equal(markSrc("cocacola"), "/api/logo/cocacola");
  assert.equal(markSrc("netflix"), "/api/logo/netflix");
});
