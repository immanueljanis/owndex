import type { BrandCard } from "@owndex/core/landing-view.ts";

/** One hero bubble: its place in percent of the hero, its size in pixels, and its place `m` in the phone row, if it has one. */
export type Float = { slug: string; key: string; short: string; x: number; y: number; size: number; delay: number; seconds: number; m?: number };

/** The open card, the bubble under the mouse, and whether Escape or a closing click hid the hover card. */
export type BubbleState = { open: string | null; hover: string | null; hush: boolean };

export type BubbleEvent =
  | { type: "click" | "enter" | "leave"; slug: string }
  | { type: "escape" | "outside" };

export const NO_BUBBLE: BubbleState = { open: null, hover: null, hush: false };

/** The one card on show: the open card, else the card under the mouse unless it was hidden. So two cards never show together. */
export function shownCard(state: BubbleState): string | null {
  return state.open ?? (state.hush ? null : state.hover);
}

/**
 * A click opens a card, or closes it and hides its hover card until the mouse leaves. Escape closes and hides the card
 * on show, and does nothing when no card shows. A tap outside closes the open card.
 */
export function bubbleReducer(state: BubbleState, event: BubbleEvent): BubbleState {
  switch (event.type) {
    case "click":
      return state.open === event.slug ? { ...state, open: null, hush: true } : { ...state, open: event.slug, hush: false };
    case "enter":
      return { ...state, hover: event.slug, hush: false };
    case "leave":
      return state.hover === event.slug ? { ...state, hover: null, hush: false } : state;
    case "escape":
      return shownCard(state) === null ? state : { ...state, open: null, hush: true };
    case "outside":
      return state.open === null ? state : { ...state, open: null };
  }
}

/** What a card says: no numbers, numbers with no way to buy yet, or numbers with a link to own the brand. */
export function cardKind(card: BrandCard | null): "empty" | "unsold" | "live" {
  if (!card) return "empty";
  return card.level === "none" ? "unsold" : "live";
}

/**
 * The classes of a bubble. `r` opens its card to the left, `t` and `b` pin the card to the top or the bottom edge,
 * so a card near an edge of the hero stays inside it. `m` also shows the bubble in the phone row.
 */
export function place(f: Float, shown: boolean): string {
  return ["fl", f.x > 50 && "r", f.y < 25 && "t", f.y > 75 && "b", f.m !== undefined && "m", shown && "open"].filter(Boolean).join(" ");
}
