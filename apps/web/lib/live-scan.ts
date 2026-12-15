import type { Box, DetectedBrand, DetectResponse } from "@owndex/core/detect.ts";
import type { ErrorCode } from "@owndex/core/http.ts";
import { usd } from "./format.ts";
import type { Size } from "./scan.ts";

/** Time between two looks at the camera. */
export const TICK_MS = 2500;
/** Time between the two thumbnails of one look, which tell if the camera is steady. */
export const STEADY_GAP_MS = 300;
/** Time without a tap after which the live scan pauses. */
export const IDLE_MS = 60_000;
/** Most frames the client sends to `/api/detect` in any 60 seconds, below the server limit of 60 per minute. */
export const MAX_SENDS_PER_MINUTE = 12;
/** Size of the grayscale thumbnail that the scene check compares. */
export const THUMB: Size = { width: 32, height: 24 };
/**
 * Scene thresholds, as the mean difference per pixel from 0 to 1 after each thumbnail loses its mean brightness, so an
 * exposure change alone is no change. A scene changed above `CHANGE`; the camera is steady below `STEADY`. These are
 * calibration values: raise `CHANGE` if a still scene sends again, lower it if a new brand does not send. In Chrome, a
 * textured scene that a hand moves by 2 percent of the view differs by about 0.1, and another scene by 0.14 to 0.3.
 */
export const CHANGE = 0.12;
export const STEADY = 0.035;

const MIN_FLOAT_CONFIDENCE = 0.5;
const MIN_VISIBLE_PCT = 2;
const CHIP = { width: 210, height: 48, gap: 8 };
/** The top of the camera view that the status line takes, in px: 14 px from the top, 36 px tall (`.cam .hint`), and a gap. */
const HINT_BAND = 14 + 36 + CHIP.gap;

/**
 * How far apart two grayscale thumbnails are: the mean absolute difference per pixel, from 0 (same) to 1, after each
 * thumbnail loses its own mean brightness. Thumbnails of different sizes count as a full change.
 */
export function sceneDiff(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length || a.length === 0) return 1;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < a.length; i++) {
    sumA += a[i];
    sumB += b[i];
  }
  const shift = (sumA - sumB) / a.length;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i] - shift);
  return diff / a.length / 255;
}

/**
 * True when a look at the camera should go to `/api/detect`: the camera is steady (its two thumbnails `first` and `second`,
 * taken `STEADY_GAP_MS` apart, differ by less than `STEADY`) and the scene changed since the last frame sent (more than
 * `CHANGE`), or no frame was sent yet.
 */
export function shouldSend(first: Uint8Array, second: Uint8Array, lastSent: Uint8Array | null): boolean {
  return sceneDiff(first, second) < STEADY && (!lastSent || sceneDiff(second, lastSent) > CHANGE);
}

/** True while fewer than `MAX_SENDS_PER_MINUTE` of the send times in `sends` (ms) fall in the 60 seconds before `now`. */
export function underCap(sends: readonly number[], now: number): boolean {
  return sends.filter((t) => now - t < 60_000).length < MAX_SENDS_PER_MINUTE;
}

/**
 * The brands of a detect answer. An answer from an older API without `brands` gives its one top-level brand, or none
 * for kind `unknown`.
 */
export function brandsOf(r: DetectResponse): DetectedBrand[] {
  return Array.isArray(r.brands) ? r.brands : r.kind === "unknown" ? [] : [r];
}

/** The name of a brand item: the brand, else the parent company, else the ticker. */
function nameOf(d: DetectedBrand): string {
  return d.brand ?? d.parentCompany ?? d.ticker ?? "";
}

function fold(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * The parts of the first line of a label: the product when it says something that the brand name does not, else null,
 * and the brand name. A "Coca-Cola can" gives no product.
 */
export function labelParts(d: DetectedBrand): { product: string | null; name: string } {
  const name = nameOf(d);
  const product = d.product ?? "";
  return { product: product && !fold(product).includes(fold(name)) ? product : null, name };
}

/** The first line of a label as one text: "iPhone · Apple", or the brand name alone. */
export function labelName(d: DetectedBrand): string {
  const { product, name } = labelParts(d);
  return product ? `${product} · ${name}` : name;
}

/** True for a guess under confidence 0.5. The server matches no stock for such a guess. */
export function notSure(d: Pick<DetectedBrand, "confidence">): boolean {
  return d.confidence < MIN_FLOAT_CONFIDENCE;
}

/**
 * The second line of a label. "Not sure yet" under confidence 0.5. A tradable match gives its ticker and price, "AAPL $190.12".
 * A match that cannot be traded gives "KO · Not on Solana yet". A brand with no stock gives "No stock", after its
 * parent company when another company owns it.
 */
export function labelLine(d: DetectedBrand): string {
  if (notSure(d)) return "Not sure yet";
  if (d.match && d.kind === "buyable") return d.priceUsd == null ? d.match.symbol : `${d.match.symbol} ${usd(d.priceUsd)}`;
  if (d.match) return `${d.match.symbol} · Not on Solana yet`;
  return d.ownedBy ? `${d.ownedBy} · No stock` : "No stock";
}

/** True when a brand gets a floating label on its box: it has a box and a confidence of at least 0.5. Else it goes to the tray. */
export function floats(d: DetectedBrand): boolean {
  return d.box !== null && !notSure(d);
}

export type TapAction = { kind: "page"; href: string } | { kind: "card" };

/**
 * What a tap on a label opens. A brand with a stock match opens its brand page, also when it cannot be traded on Solana:
 * the page shows the data without a buy. Every other label opens its result card: a brand with no stock, or a guess that
 * is not sure (the server matches no stock under confidence 0.5).
 */
export function tapAction(d: DetectedBrand): TapAction {
  return d.match ? { kind: "page", href: `/app/b/${encodeURIComponent(d.match.id)}` } : { kind: "card" };
}

export type Rect = { left: number; top: number; width: number; height: number };

/**
 * Where a box of the video frame shows in a view that crops the video with `object-fit: cover`, in percent of the view,
 * cut to the view. Null when the video or the view has no size, or when less than 2 percent of the box width or height
 * stays in view, so the brand goes to the tray.
 */
export function coverBox(box: Box, video: Size, view: Size): Rect | null {
  if (!(video.width > 0 && video.height > 0 && view.width > 0 && view.height > 0)) return null;
  const scale = Math.max(view.width / video.width, view.height / video.height);
  const axis = (start: number, size: number, frame: number, shown: number) => {
    const offset = (shown - frame * scale) / 2;
    const from = Math.max(0, ((start * frame * scale + offset) / shown) * 100);
    const to = Math.min(100, (((start + size) * frame * scale + offset) / shown) * 100);
    return [from, to - from] as const;
  };
  const [left, width] = axis(box.x, box.width, video.width, view.width);
  const [top, height] = axis(box.y, box.height, video.height, view.height);
  return width < MIN_VISIBLE_PCT || height < MIN_VISIBLE_PCT ? null : { left, top, width, height };
}

export type ChipAt = "above" | "inside" | "below";

function overlaps(a: Rect, b: Rect): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

/**
 * Where the chip of each label sits, in the order of `rects` (percent of a view of `view` px). No chip goes into the top
 * band of the view that the status line takes (`HINT_BAND`, 58 px), so the status line never covers a chip. A chip goes
 * above its box when it fits under that band, else inside the top of the box, `drop` px under the top of the box: 8 px,
 * or more so that the chip clears the band. It moves below the box when that first place would cover a chip placed
 * before it and below fits between the band and the bottom of the view. It is aligned to the right edge of the box when
 * the box center is right of the middle. The chip size is an estimate (210 by 48 px).
 */
export function chipPlaces(rects: readonly Rect[], view: Size): { at: ChipAt; right: boolean; drop: number }[] {
  const pct = (px: number, of: number) => (px / of) * 100;
  const width = pct(CHIP.width, view.width);
  const height = pct(CHIP.height, view.height);
  const gap = pct(CHIP.gap, view.height);
  const band = pct(HINT_BAND, view.height);
  const placed: Rect[] = [];
  return rects.map((rect) => {
    const right = rect.left + rect.width / 2 > 50;
    const drop = Math.max(CHIP.gap, HINT_BAND - (rect.top / 100) * view.height);
    const tops: Record<ChipAt, number> = { above: rect.top - gap - height, inside: rect.top + pct(drop, view.height), below: rect.top + rect.height + gap };
    const chip = (at: ChipAt): Rect => ({ left: right ? rect.left + rect.width - width : rect.left, top: tops[at], width, height });
    const first: ChipAt = tops.above >= band ? "above" : "inside";
    const fitsBelow = tops.below >= band && tops.below + height <= 100;
    const at = fitsBelow && placed.some((p) => overlaps(p, chip(first))) ? "below" : first;
    placed.push(chip(at));
    return { at, right, drop };
  });
}

export type Label = { key: string; brand: DetectedBrand; leaving: boolean };

/**
 * The labels after a new answer. Each brand of the answer is a label, in the order of the answer. A brand keeps the key
 * of a label of the previous answer for the same brand: first one with the same folded name, else one with the same
 * match id. So its chip updates in place when the order, the spelling or the match changes. A new brand is keyed by its
 * match id, else its name in lower case, with `#1`, `#2` and so on when that key is taken. A label of the previous answer
 * that the new answer does not hold stays, marked `leaving`, so it can fade out; a label already leaving stays as it is.
 */
export function mergeLabels(previous: readonly Label[], brands: readonly DetectedBrand[]): Label[] {
  const next: Label[] = [];
  const taken = (key: string) => next.some((l) => l.key === key);
  for (const brand of brands) {
    const free = previous.filter((l) => !taken(l.key));
    const same =
      free.find((l) => fold(nameOf(l.brand)) === fold(nameOf(brand))) ??
      (brand.match ? free.find((l) => l.brand.match?.id === brand.match?.id) : undefined);
    const base = same?.key ?? brand.match?.id ?? nameOf(brand).toLowerCase();
    let key = base;
    for (let n = 1; taken(key); n++) key = `${base}#${n}`;
    next.push({ key, brand, leaving: false });
  }
  const gone = previous.filter((l) => !taken(l.key)).map((l) => ({ ...l, leaving: true }));
  return [...next, ...gone];
}

/** One answer of the live scan: its brands and the size of the video frame that their boxes refer to. */
export type Answer = { brands: readonly DetectedBrand[]; frame: Size };

/**
 * The labels on the camera. `held` is an answer that came while a finger was down on a chip (`pressed`). `opening` is the
 * key of the chip that a tap opens.
 */
export type LiveView = { labels: Label[]; frame: Size | null; held: Answer | null; pressed: boolean; opening: string | null };

export type LiveEvent =
  | { type: "answer"; answer: Answer }
  | { type: "press"; down: boolean }
  | { type: "open"; key: string }
  | { type: "settle" }
  | { type: "clear" };

export const EMPTY_VIEW: LiveView = { labels: [], frame: null, held: null, pressed: false, opening: null };

/**
 * The next state of the labels. An answer replaces the labels (`mergeLabels`) and the frame, unless a finger is down on a
 * chip: then the answer is held, so no chip moves under the finger, and the release applies the latest held answer. After
 * a tap opens a chip, answers are dropped and that chip stays, not leaving, until the page changes. `settle` removes the
 * labels that finished leaving, but not while a finger is down. A lift without a press, such as a mouse that leaves a chip,
 * changes nothing. `clear` empties all.
 */
export function liveView(view: LiveView, event: LiveEvent): LiveView {
  switch (event.type) {
    case "answer":
      if (view.opening) return view;
      if (view.pressed) return { ...view, held: event.answer };
      return { ...view, labels: mergeLabels(view.labels, event.answer.brands), frame: event.answer.frame, held: null };
    case "press":
      if (event.down) return { ...view, pressed: true };
      if (!view.pressed) return view;
      if (!view.held || view.opening) return { ...view, pressed: false, held: null };
      return liveView({ ...view, pressed: false }, { type: "answer", answer: view.held });
    case "open":
      return { ...view, opening: event.key, held: null, labels: view.labels.map((l) => (l.key === event.key ? { ...l, leaving: false } : l)) };
    case "settle":
      return view.pressed ? view : { ...view, labels: view.labels.filter((l) => !l.leaving) };
    case "clear":
      return EMPTY_VIEW;
  }
}

export type PauseReason = "idle" | "hidden" | "RATE_LIMITED" | "BUSY" | "CONFIG_MISSING";

/** Why the live scan paused, in plain words, under "Tap to keep scanning". */
export const PAUSE_COPY: Record<PauseReason, string> = {
  idle: "Paused after a minute without a tap.",
  hidden: "Paused while this tab was in the background.",
  RATE_LIMITED: "Paused: too many scans in a short time. Wait a minute.",
  BUSY: "Paused: Owndex is busy right now. Try again in a few minutes.",
  CONFIG_MISSING: "Scanning is not set up yet. Type a name instead.",
};

/** The error codes of `/api/detect` that pause the live scan, because the next frames would fail the same way. */
export function pauseFor(code: ErrorCode | "NETWORK"): PauseReason | null {
  return code === "RATE_LIMITED" || code === "BUSY" || code === "CONFIG_MISSING" ? code : null;
}
