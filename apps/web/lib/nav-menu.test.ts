import assert from "node:assert/strict";
import { test } from "node:test";
import { menuReducer, type MenuEvent, type MenuState } from "./nav-menu.ts";

function run(...events: MenuEvent[]): MenuState {
  return events.reduce(menuReducer, null);
}

test("the mouse opens the menu and the close delay closes it", () => {
  assert.equal(run({ type: "enter" }), "hover");
  assert.equal(run({ type: "enter" }, { type: "leave" }), null);
});

test("a mouse click on a hover menu pins it open, so the delay no longer closes it", () => {
  assert.equal(run({ type: "enter" }, { type: "press", mouse: true }), "pin");
  assert.equal(run({ type: "enter" }, { type: "press", mouse: true }, { type: "leave" }), "pin");
});

test("a second mouse click closes a pinned menu", () => {
  assert.equal(run({ type: "enter" }, { type: "press", mouse: true }, { type: "press", mouse: true }), null);
});

test("a tap opens the menu and a second tap closes it", () => {
  assert.equal(run({ type: "press", mouse: false }), "pin");
  assert.equal(run({ type: "press", mouse: false }, { type: "press", mouse: false }), null);
});

test("keyboard focus opens the menu, and Enter on the open menu closes it", () => {
  assert.equal(run({ type: "focus" }), "focus");
  assert.equal(run({ type: "focus" }, { type: "press", mouse: false }), null);
});

test("focus that leaves the menu closes it, unless the mouse holds it open", () => {
  assert.equal(run({ type: "focus" }, { type: "blur" }), null);
  assert.equal(run({ type: "press", mouse: false }, { type: "blur" }), null);
  assert.equal(run({ type: "enter" }, { type: "blur" }), "hover");
});

test("focus or the mouse does not change how an open menu opened", () => {
  assert.equal(run({ type: "press", mouse: false }, { type: "enter" }), "pin");
  assert.equal(run({ type: "enter" }, { type: "focus" }), "hover");
  assert.equal(run({ type: "focus" }, { type: "leave" }), "focus");
});

test("Escape, a click outside and a used link close the menu however it opened", () => {
  for (const type of ["escape", "outside", "follow"] as const) {
    assert.equal(run({ type: "enter" }, { type }), null);
    assert.equal(run({ type: "focus" }, { type }), null);
    assert.equal(run({ type: "press", mouse: true }, { type }), null);
  }
});

test("a closed menu stays closed on a leave, a blur or Escape", () => {
  for (const type of ["leave", "blur", "escape", "outside", "follow"] as const) assert.equal(run({ type }), null);
});
