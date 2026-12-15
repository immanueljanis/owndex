import assert from "node:assert/strict";
import { test } from "node:test";
import type { DetectedBrand, DetectResponse } from "@owndex/core/detect.ts";
import {
  CHANGE,
  EMPTY_VIEW,
  MAX_SENDS_PER_MINUTE,
  STEADY,
  brandsOf,
  chipPlaces,
  coverBox,
  floats,
  labelLine,
  labelName,
  labelParts,
  liveView,
  mergeLabels,
  notSure,
  pauseFor,
  sceneDiff,
  shouldSend,
  tapAction,
  underCap,
  type LiveView,
} from "./live-scan.ts";
import { THUMBS } from "./live-scan.fixture.ts";

const KO: DetectedBrand = {
  brand: "Coca-Cola",
  parentCompany: "The Coca-Cola Company",
  ticker: "KO",
  product: "Coca-Cola can",
  via: "logo",
  item: "330 ml can of Coca-Cola",
  itemPriceUsd: 1.5,
  confidence: 0.9,
  box: { x: 0.1, y: 0.3, width: 0.3, height: 0.5 },
  match: { id: "coca-cola", name: "Coca-Cola", symbol: "KO" },
  tradable: true,
  priceUsd: 61.25,
  kind: "buyable",
  ownedBy: null,
};
const AAPL: DetectedBrand = {
  ...KO,
  brand: "Apple",
  parentCompany: "Apple Inc.",
  ticker: "AAPL",
  product: "iPhone",
  via: "product",
  confidence: 0.7,
  box: { x: 0.6, y: 0.3, width: 0.2, height: 0.4 },
  match: { id: "apple", name: "Apple", symbol: "AAPL" },
  priceUsd: 190.1,
};

function thumb(fill: (i: number) => number, length = 32 * 24): Uint8Array {
  return Uint8Array.from({ length }, (_, i) => fill(i));
}

test("sceneDiff is 0 for the same picture and ignores a change of brightness alone", () => {
  const scene = thumb((i) => (i * 37) % 200);
  assert.equal(sceneDiff(scene, scene), 0);
  assert.equal(sceneDiff(scene, thumb((i) => ((i * 37) % 200) + 40)), 0);
});

test("sceneDiff is large for another picture and 1 for thumbnails of different sizes", () => {
  const left = thumb((i) => (i % 32 < 16 ? 220 : 20));
  const right = thumb((i) => (i % 32 < 16 ? 20 : 220));
  assert.ok(sceneDiff(left, right) > 0.7);
  assert.equal(sceneDiff(left, thumb(() => 0, 10)), 1);
  assert.equal(sceneDiff(new Uint8Array(), new Uint8Array()), 1);
});

test("shouldSend needs a steady camera and a changed scene, and sends the first steady look", () => {
  const can = thumb((i) => (i % 32 < 16 ? 200 : 40));
  const shake = thumb((i) => ((i + 3) % 32 < 16 ? 200 : 40));
  const wall = thumb(() => 120);
  const noisy = thumb((i) => (i % 32 < 16 ? 200 : 40) + (i % 2 ? 2 : -2));
  assert.equal(shouldSend(can, can, null), true, "first look");
  assert.equal(shouldSend(can, shake, null), false, "camera moves");
  assert.equal(shouldSend(can, noisy, can), false, "same scene with sensor noise");
  assert.equal(shouldSend(wall, wall, can), true, "new scene");
  assert.ok(sceneDiff(can, noisy) < STEADY && sceneDiff(wall, can) > CHANGE);
});

test("shouldSend sends a steady new scene, but not again when the hand drifts by 2 percent of the view", () => {
  const [shelf, tremor, drift, can] = [THUMBS.shelf, THUMBS.shelfTremor, THUMBS.shelfDrift, THUMBS.can].map((b) => Uint8Array.from(Buffer.from(b, "base64")));
  assert.equal(shouldSend(shelf, tremor, null), true, "a hand tremor is steady");
  assert.equal(shouldSend(drift, drift, shelf), false, "a small drift is the same scene");
  assert.equal(shouldSend(can, can, shelf), true, "another scene");
});

test("underCap allows 12 sends in any 60 seconds", () => {
  const now = 1_000_000;
  const full = Array.from({ length: MAX_SENDS_PER_MINUTE }, (_, i) => now - 59_000 + i * 1000);
  assert.equal(MAX_SENDS_PER_MINUTE, 12);
  assert.equal(underCap(full.slice(1), now), true);
  assert.equal(underCap(full, now), false);
  assert.equal(underCap(full, now + 1001), true, "the oldest send leaves the window");
  assert.equal(underCap([], now), true);
});

test("brandsOf reads the list, and an older answer without it gives its one brand or none", () => {
  const answer = { ...KO, brands: [KO, AAPL], attribution: "Data by CoinGecko API" } as DetectResponse;
  assert.deepEqual(brandsOf(answer), [KO, AAPL]);
  const old = { ...KO, attribution: "Data by CoinGecko API" } as unknown as DetectResponse;
  assert.deepEqual(brandsOf(old), [old]);
  assert.deepEqual(brandsOf({ ...old, kind: "unknown" }), []);
});

test("labelName shows the product with the brand, unless the product already names the brand", () => {
  assert.equal(labelName(AAPL), "iPhone · Apple");
  assert.equal(labelName(KO), "Coca-Cola");
  assert.equal(labelName({ ...KO, product: null }), "Coca-Cola");
  assert.equal(labelName({ ...AAPL, product: "PlayStation controller", brand: "Sony" }), "PlayStation controller · Sony");
  assert.equal(labelName({ ...AAPL, product: "PlayStation controller", brand: "PlayStation" }), "PlayStation");
  assert.equal(labelName({ ...KO, brand: null, product: null }), "The Coca-Cola Company");
  assert.equal(labelName({ ...KO, brand: null, parentCompany: null, product: null }), "KO");
  assert.deepEqual(labelParts(AAPL), { product: "iPhone", name: "Apple" });
  assert.deepEqual(labelParts(KO), { product: null, name: "Coca-Cola" });
});

test("labelLine gives the price, the Solana state, no stock, or not sure", () => {
  assert.equal(labelLine(AAPL), "AAPL $190.10");
  assert.equal(labelLine({ ...KO, priceUsd: null }), "KO");
  assert.equal(labelLine({ ...KO, kind: "not-buyable", tradable: false }), "KO · Not on Solana yet");
  assert.equal(labelLine({ ...KO, match: null, kind: "no-stock", ownedBy: null }), "No stock");
  assert.equal(labelLine({ ...KO, brand: "Instagram", match: null, kind: "no-stock", ownedBy: "Meta" }), "Meta · No stock");
  assert.equal(labelLine({ ...KO, confidence: 0.49, match: null, kind: "no-stock" }), "Not sure yet");
});

test("floats needs a box and a confidence of at least 0.5", () => {
  assert.equal(floats(KO), true);
  assert.equal(floats({ ...KO, confidence: 0.5 }), true);
  assert.equal(floats({ ...KO, confidence: 0.49 }), false);
  assert.equal(floats({ ...KO, box: null }), false);
});

test("coverBox maps a box through the crop of object-fit cover", () => {
  const box = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
  assert.deepEqual(coverBox(box, { width: 640, height: 480 }, { width: 320, height: 240 }), { left: 25, top: 25, width: 50, height: 50 });
  const tall = coverBox(box, { width: 400, height: 400 }, { width: 300, height: 400 });
  assert.ok(tall);
  assert.deepEqual([tall.left, tall.top, tall.height].map((n) => Math.round(n * 100) / 100), [16.67, 25, 50]);
  assert.equal(Math.round(tall.width * 100) / 100, 66.67);
});

test("coverBox cuts a box to the view and drops one that the crop hides", () => {
  const view = { width: 300, height: 400 };
  const video = { width: 400, height: 400 };
  const edge = coverBox({ x: 0, y: 0.1, width: 0.3, height: 0.2 }, video, view);
  assert.ok(edge);
  assert.equal(edge.left, 0);
  assert.equal(Math.round(edge.width * 100) / 100, 23.33);
  assert.equal(coverBox({ x: 0, y: 0.1, width: 0.12, height: 0.2 }, video, view), null);
  assert.equal(coverBox({ x: 0, y: 0, width: 1, height: 1 }, { width: 0, height: 0 }, view), null);
  assert.equal(coverBox({ x: 0, y: 0, width: 1, height: 1 }, video, { width: 0, height: 400 }), null);
});

test("chipPlaces puts a chip above its box, inside it near the top, and on the right for a box on the right", () => {
  const view = { width: 400, height: 520 };
  assert.deepEqual(chipPlaces([{ left: 10, top: 22, width: 20, height: 20 }], view), [{ at: "above", right: false, drop: 8 }]);
  assert.deepEqual(chipPlaces([{ left: 60, top: 19.9, width: 20, height: 20 }], view), [{ at: "inside", right: true, drop: 8 }]);
  assert.deepEqual(chipPlaces([], view), []);
});

test("chipPlaces moves a chip below its box when it would cover an earlier chip, if below fits", () => {
  const view = { width: 358, height: 477 };
  const can = { left: 14, top: 21.6, width: 34, height: 58 };
  const logo = { left: 67, top: 42, width: 12, height: 14 };
  assert.deepEqual(chipPlaces([can, logo], view), [
    { at: "inside", right: false, drop: 8 },
    { at: "below", right: true, drop: 8 },
  ]);
  const lowCan = { ...can, top: 60, height: 30 };
  const low = { ...logo, top: 62, height: 30 };
  assert.deepEqual(chipPlaces([lowCan, low], view)[1], { at: "above", right: true, drop: 8 }, "below does not fit");
  const far = { left: 70, top: 75, width: 20, height: 10 };
  assert.deepEqual(chipPlaces([can, far], view)[1], { at: "above", right: true, drop: 8 }, "no overlap");
});

test("chipPlaces keeps each chip under the status line at the top of the view", () => {
  const view = { width: 640, height: 480 };
  const box = (top: number) => ({ left: 30, top, width: 22, height: 60 });
  assert.deepEqual(chipPlaces([box(0)], view), [{ at: "inside", right: false, drop: 58 }], "a box from the top edge");
  assert.deepEqual(chipPlaces([box(5)], view), [{ at: "inside", right: false, drop: 34 }], "a box 24 px from the top");
  assert.deepEqual(chipPlaces([box(21.7)], view), [{ at: "inside", right: false, drop: 8 }], "above would reach into the status line");
  assert.deepEqual(chipPlaces([box(25)], view), [{ at: "above", right: false, drop: 8 }], "above clears the status line");
  const strip = { left: 10, top: 0, width: 40, height: 5 };
  const inStrip = { left: 12, top: 0, width: 30, height: 4 };
  assert.deepEqual(
    chipPlaces([strip, inStrip], view).map((p) => p.at),
    ["inside", "inside"],
    "below a box that ends in the status line is not a place",
  );
});

test("mergeLabels keeps the order of the answer and marks a missing brand as leaving", () => {
  const first = mergeLabels([], [KO, AAPL]);
  assert.deepEqual(first.map((l) => [l.key, l.leaving]), [["coca-cola", false], ["apple", false]]);
  const second = mergeLabels(first, [{ ...AAPL, priceUsd: 191 }]);
  assert.deepEqual(second.map((l) => [l.key, l.leaving]), [["apple", false], ["coca-cola", true]]);
  assert.equal(second[0].brand.priceUsd, 191);
  const third = mergeLabels(second, [KO]);
  assert.deepEqual(third.map((l) => [l.key, l.leaving]), [["coca-cola", false], ["apple", true]]);
  assert.deepEqual(mergeLabels(third, []).map((l) => l.leaving), [true, true]);
});

test("mergeLabels gives a second brand of the same stock its own key, and keys a brand without a stock by name", () => {
  const sprite = { ...KO, brand: "Sprite", product: "Sprite bottle" };
  const fizzo = { ...KO, brand: "Fizzo", match: null, kind: "no-stock" as const };
  assert.deepEqual(mergeLabels([], [KO, sprite, fizzo]).map((l) => l.key), ["coca-cola", "coca-cola#1", "fizzo"]);
});

test("pauseFor pauses only for the errors that the next frame would repeat", () => {
  assert.equal(pauseFor("RATE_LIMITED"), "RATE_LIMITED");
  assert.equal(pauseFor("BUSY"), "BUSY");
  assert.equal(pauseFor("CONFIG_MISSING"), "CONFIG_MISSING");
  assert.equal(pauseFor("UPSTREAM_ERROR"), null);
  assert.equal(pauseFor("NETWORK"), null);
});

const SAMSUNG: DetectedBrand = {
  ...KO,
  brand: "Samsung",
  parentCompany: "Samsung Electronics",
  ticker: null,
  product: "Galaxy phone",
  match: null,
  tradable: null,
  priceUsd: null,
  kind: "no-stock",
  ownedBy: "Samsung Electronics",
};

test("tapAction opens the brand page of a match, tradable or not, and the result card of any other label", () => {
  assert.deepEqual(tapAction(KO), { kind: "page", href: "/app/b/coca-cola" });
  assert.deepEqual(tapAction({ ...KO, kind: "not-buyable", tradable: false }), { kind: "page", href: "/app/b/coca-cola" }, "Not on Solana yet");
  assert.deepEqual(tapAction({ ...KO, match: { id: "a b/c", name: "AB", symbol: "AB" } }), { kind: "page", href: "/app/b/a%20b%2Fc" });
  assert.deepEqual(tapAction(SAMSUNG), { kind: "card" }, "no stock");
  assert.deepEqual(tapAction({ ...SAMSUNG, confidence: 0.4 }), { kind: "card" }, "not sure");
  assert.deepEqual(tapAction({ ...SAMSUNG, brand: null, kind: "unknown" }), { kind: "card" }, "unknown");
  assert.equal(notSure({ confidence: 0.49 }), true);
  assert.equal(notSure({ confidence: 0.5 }), false);
});

test("mergeLabels keeps the key of a brand when the order, the spelling or the match changes", () => {
  const first = mergeLabels([], [KO, AAPL]);
  const swapped = mergeLabels(first, [AAPL, { ...KO, brand: "Coca Cola" }]);
  assert.deepEqual(swapped.map((l) => [l.key, l.leaving]), [["apple", false], ["coca-cola", false]]);
  const lost = mergeLabels(swapped, [{ ...KO, brand: "Coca Cola", match: null, kind: "no-stock" }]);
  assert.deepEqual(lost.map((l) => l.key), ["coca-cola", "apple"]);
  const nameless = mergeLabels(first, [{ ...KO, brand: "Coke" }]);
  assert.equal(nameless[0].key, "coca-cola", "same match id");
  const samsung = mergeLabels([], [SAMSUNG]);
  assert.equal(mergeLabels(samsung, [{ ...SAMSUNG, brand: "SAMSUNG", confidence: 0.4 }])[0].key, "samsung");
});

test("mergeLabels keeps each of two brands of one stock on its own key when they swap places", () => {
  const sprite = { ...KO, brand: "Sprite", product: "Sprite bottle" };
  const first = mergeLabels([], [KO, sprite]);
  assert.deepEqual(first.map((l) => l.key), ["coca-cola", "coca-cola#1"]);
  const swapped = mergeLabels(first, [sprite, KO]);
  assert.deepEqual(swapped.map((l) => [l.brand.brand, l.key]), [["Sprite", "coca-cola#1"], ["Coca-Cola", "coca-cola"]]);
  const back = mergeLabels(mergeLabels(first, [sprite]), [KO, sprite]);
  assert.deepEqual(back.map((l) => [l.key, l.leaving]), [["coca-cola", false], ["coca-cola#1", false]], "a leaving label comes back");
});

const FRAME = { width: 640, height: 480 };
const answer = (...brands: DetectedBrand[]) => ({ type: "answer" as const, answer: { brands, frame: FRAME } });
const run = (view: LiveView, ...events: Parameters<typeof liveView>[1][]) => events.reduce(liveView, view);

test("liveView holds an answer while a finger is down on a chip and applies the latest one on the lift", () => {
  const shown = run(EMPTY_VIEW, answer(KO));
  const down = run(shown, { type: "press", down: true }, answer(AAPL), answer(AAPL, SAMSUNG));
  assert.deepEqual(down.labels, shown.labels, "no chip moves under the finger");
  assert.deepEqual(down.held?.brands, [AAPL, SAMSUNG]);
  const up = liveView(down, { type: "press", down: false });
  assert.deepEqual(up.labels.map((l) => [l.key, l.leaving]), [["apple", false], ["samsung", false], ["coca-cola", true]]);
  assert.equal(up.held, null);
  assert.equal(up.pressed, false);
  assert.deepEqual(liveView(run(shown, { type: "press", down: true }), { type: "press", down: false }), shown, "a lift with nothing held");
  assert.equal(liveView(shown, { type: "press", down: false }), shown, "a lift without a press");
});

test("liveView keeps leaving labels while a finger is down and removes them after", () => {
  const leaving = run(EMPTY_VIEW, answer(KO), answer(AAPL));
  const down = run(leaving, { type: "press", down: true }, { type: "settle" });
  assert.equal(down.labels.length, 2);
  assert.deepEqual(run(down, { type: "press", down: false }, { type: "settle" }).labels.map((l) => l.key), ["apple"]);
});

test("liveView keeps an opened chip as it is and drops later answers", () => {
  const leaving = run(EMPTY_VIEW, answer(KO), { type: "press", down: true }, answer(AAPL), { type: "press", down: false });
  assert.equal(leaving.labels.find((l) => l.key === "coca-cola")?.leaving, true);
  const opened = liveView(leaving, { type: "open", key: "coca-cola" });
  assert.equal(opened.opening, "coca-cola");
  assert.equal(opened.labels.find((l) => l.key === "coca-cola")?.leaving, false, "the opened chip stays");
  const later = run(opened, answer(SAMSUNG), { type: "press", down: true }, answer(SAMSUNG), { type: "press", down: false }, { type: "settle" });
  assert.deepEqual(later.labels.map((l) => l.key), ["apple", "coca-cola"]);
  assert.equal(later.held, null);
  assert.deepEqual(liveView(later, { type: "clear" }), EMPTY_VIEW);
});
