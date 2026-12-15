import assert from "node:assert/strict";
import { test } from "node:test";
import { bubbleReducer, cardKind, NO_BUBBLE, place, shownCard, type BubbleEvent, type BubbleState, type Float } from "./bubbles.ts";
import type { BrandCard } from "@owndex/core/landing-view.ts";

function run(...events: BubbleEvent[]): BubbleState {
  return events.reduce(bubbleReducer, NO_BUBBLE);
}

function card(level: BrandCard["level"]): BrandCard {
  return { id: "nike", name: "Nike", symbol: "NKE", price: 60, change24hPct: null, change1yPct: null, series: [1, 2], level };
}

function float(x: number, y: number, m?: number): Float {
  return { slug: "nike", key: "nke", short: "Nike", x, y, size: 50, delay: 0, seconds: 5, m };
}

test("a mouse over a bubble shows its card, and leaving hides it", () => {
  assert.equal(shownCard(run({ type: "enter", slug: "apple" })), "apple");
  assert.equal(shownCard(run({ type: "enter", slug: "apple" }, { type: "leave", slug: "apple" })), null);
});

test("an open card stays the only card on show while the mouse is over another bubble", () => {
  const state = run({ type: "click", slug: "apple" }, { type: "enter", slug: "nike" });
  assert.equal(shownCard(state), "apple");
});

test("a second click closes the card even with the mouse still on the bubble, until the mouse leaves", () => {
  const closed = run({ type: "enter", slug: "apple" }, { type: "click", slug: "apple" }, { type: "click", slug: "apple" });
  assert.equal(shownCard(closed), null);
  assert.equal(shownCard(bubbleReducer(bubbleReducer(closed, { type: "leave", slug: "apple" }), { type: "enter", slug: "apple" })), "apple");
});

test("a click on another bubble moves the open card there", () => {
  assert.equal(shownCard(run({ type: "click", slug: "apple" }, { type: "click", slug: "nike" })), "nike");
});

test("Escape hides the card on show and leaves hover off until the mouse leaves", () => {
  const hidden = run({ type: "enter", slug: "apple" }, { type: "escape" });
  assert.equal(shownCard(hidden), null);
  assert.equal(shownCard(run({ type: "click", slug: "apple" }, { type: "escape" })), null);
  assert.equal(shownCard(bubbleReducer(bubbleReducer(hidden, { type: "leave", slug: "apple" }), { type: "enter", slug: "nike" })), "nike");
});

test("Escape with no card on show changes nothing, so a later hover still shows its card", () => {
  const state = run({ type: "escape" });
  assert.equal(state, NO_BUBBLE);
  assert.equal(shownCard(bubbleReducer(state, { type: "enter", slug: "apple" })), "apple");
});

test("a tap outside closes the open card", () => {
  assert.equal(shownCard(run({ type: "click", slug: "apple" }, { type: "outside" })), null);
});

test("a card with no numbers, with no pool and with a pool says three different things", () => {
  assert.equal(cardKind(null), "empty");
  assert.equal(cardKind(card("none")), "unsold");
  assert.equal(cardKind(card("easy")), "live");
  assert.equal(cardKind(card("hard")), "live");
});

test("a bubble near an edge opens its card toward the middle of the hero", () => {
  assert.equal(place(float(9, 23, 14), false), "fl t m");
  assert.equal(place(float(80, 21, 86), true), "fl r t m open");
  assert.equal(place(float(75, 85), false), "fl r b");
  assert.equal(place(float(5, 50), false), "fl");
});
