import assert from "node:assert/strict";
import { test } from "node:test";
import { CAMERA_COPY, SAMPLES, cameraFailure, encodeWithin, fitSize, guessLine, parentLine, resultKind, scanOf, searchFirst } from "./scan.ts";

const match = { id: "coca-cola", name: "Coca-Cola", symbol: "KO" };

test("fitSize keeps the ratio and the longest edge at 1024", () => {
  assert.deepEqual(fitSize(4000, 3000), { width: 1024, height: 768 });
  assert.deepEqual(fitSize(1500, 3000), { width: 512, height: 1024 });
});

test("fitSize never scales up and never returns 0", () => {
  assert.deepEqual(fitSize(640, 480), { width: 640, height: 480 });
  assert.deepEqual(fitSize(1024, 1024), { width: 1024, height: 1024 });
  assert.deepEqual(fitSize(10000, 1), { width: 1024, height: 1 });
});

test("encodeWithin renders once when the text fits", () => {
  const sizes: Array<[number, number]> = [];
  const out = encodeWithin(2000, 1000, (w, h) => (sizes.push([w, h]), "abc"));
  assert.equal(out, "abc");
  assert.deepEqual(sizes, [[1024, 512]]);
});

test("encodeWithin shrinks and retries when the text is too long", () => {
  const sizes: number[] = [];
  const out = encodeWithin(1000, 1000, (w) => (sizes.push(w), "x".repeat(w)), 600);
  assert.equal(out?.length, 563);
  assert.deepEqual(sizes, [1000, 750, 563]);
});

test("encodeWithin gives up when no size fits", () => {
  assert.equal(encodeWithin(1000, 1000, () => "x".repeat(10), 5), null);
});

test("encodeWithin returns null for an empty image or an empty render", () => {
  assert.equal(encodeWithin(0, 100, () => "abc"), null);
  assert.equal(encodeWithin(100, 100, () => ""), null);
});

test("resultKind picks the four result screens", () => {
  assert.equal(resultKind({ brand: "Coke", match, tradable: true }), "buyable");
  assert.equal(resultKind({ brand: "Coke", match, tradable: false }), "not-buyable");
  assert.equal(resultKind({ brand: "Coke", match, tradable: null }), "not-buyable");
  assert.equal(resultKind({ brand: null, match, tradable: true }), "buyable");
  assert.equal(resultKind({ brand: "Local Bakery", match: null, tradable: null }), "no-stock");
  assert.equal(resultKind({ brand: null, match: null, tradable: null }), "unknown");
});

test("parentLine names the parent only when it differs", () => {
  assert.equal(parentLine({ brand: "Instagram", parentCompany: "Meta" }), "Instagram is owned by Meta");
  assert.equal(parentLine({ brand: "Apple", parentCompany: "Apple Inc." }), null);
  assert.equal(parentLine({ brand: "Coca-Cola", parentCompany: "The Coca-Cola Company" }), null);
  assert.equal(parentLine({ brand: "McDonald's", parentCompany: "McDonald’s Corporation" }), null);
  assert.equal(parentLine({ brand: "Coke", parentCompany: null }), null);
  assert.equal(parentLine({ brand: null, parentCompany: "Meta" }), null);
});

test("guessLine labels the price as a guess and hides when data is missing", () => {
  assert.equal(guessLine({ item: "330 ml can of Coca-Cola", itemPriceUsd: 0.5 }), "330 ml can of Coca-Cola: about $0.50, our guess");
  assert.equal(guessLine({ item: "Fries", itemPriceUsd: null }), null);
  assert.equal(guessLine({ item: null, itemPriceUsd: 3 }), null);
  assert.equal(guessLine({ item: "Fries", itemPriceUsd: 0 }), null);
});

test("scanOf builds a history entry only for a match", () => {
  assert.deepEqual(scanOf({ brand: "Coke", match }), { id: "coca-cola", symbol: "KO", name: "Coca-Cola", brand: "Coke" });
  assert.equal(scanOf({ brand: "Coke", match: null }), null);
});

test("cameraFailure separates a refusal from a missing camera", () => {
  assert.equal(cameraFailure({ name: "NotAllowedError" }), "denied");
  assert.equal(cameraFailure({ name: "SecurityError" }), "denied");
  assert.equal(cameraFailure({ name: "NotFoundError" }), "none");
  assert.equal(cameraFailure(null), "none");
});

test("searchFirst is true only for the day limit and the missing setup", () => {
  assert.equal(searchFirst("RATE_LIMITED"), true);
  assert.equal(searchFirst("CONFIG_MISSING"), true);
  assert.equal(searchFirst("UPSTREAM_ERROR"), false);
  assert.equal(searchFirst("NETWORK"), false);
});

test("the sample list has three names and every camera problem has copy", () => {
  assert.equal(SAMPLES.length, 3);
  assert.deepEqual(Object.keys(CAMERA_COPY).sort(), ["denied", "insecure", "none"]);
});
