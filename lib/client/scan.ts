import type { DetectResponse } from "../detect.ts";
import type { ApiError } from "./api.ts";
import { usd } from "./format.ts";

export const MAX_EDGE = 1024;
export const JPEG_QUALITY = 0.8;
export const MAX_BASE64 = 2_000_000;

const SHRINK_FACTOR = 0.75;
const SHRINK_TRIES = 6;

export type Size = { width: number; height: number };

/** Scales a size down so its longest edge is at most `maxEdge`. A small image is never scaled up. */
export function fitSize(width: number, height: number, maxEdge = MAX_EDGE): Size {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Encodes an image as base64 JPEG with the longest edge at most 1024 px.
 * `render` draws the image at the given size and returns base64 without the `data:` prefix.
 * When the text is longer than `maxLength`, the size shrinks by a quarter and `render` runs again.
 * It returns null for an empty image, an empty render, or when no size fits.
 */
export function encodeWithin(width: number, height: number, render: (width: number, height: number) => string, maxLength = MAX_BASE64): string | null {
  if (!(width > 0) || !(height > 0)) return null;
  let size = fitSize(width, height);
  for (let attempt = 0; attempt < SHRINK_TRIES; attempt++) {
    const base64 = render(size.width, size.height);
    if (!base64) return null;
    if (base64.length <= maxLength) return base64;
    size = fitSize(size.width * SHRINK_FACTOR, size.height * SHRINK_FACTOR, Infinity);
  }
  return null;
}

export type ResultKind = "buyable" | "not-buyable" | "no-stock" | "unknown";

/**
 * Chooses which of the four result screens a detection gets.
 * `buyable`: a stock matched and it can be traded on Solana. `not-buyable`: a stock matched but it cannot.
 * `no-stock`: a brand was seen but no stock matched. `unknown`: no brand was seen.
 */
export function resultKind(d: Pick<DetectResponse, "brand" | "match" | "tradable">): ResultKind {
  if (d.match) return d.tradable === true ? "buyable" : "not-buyable";
  return d.brand ? "no-stock" : "unknown";
}

function fold(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
}

/**
 * "Instagram is owned by Meta". It is null when the parent is missing or is the brand itself.
 * "Apple" and "Apple Inc." count as the same name, because one folded name holds the other.
 */
export function parentLine(d: Pick<DetectResponse, "brand" | "parentCompany">): string | null {
  const { brand, parentCompany } = d;
  if (!brand || !parentCompany) return null;
  const a = fold(brand);
  const b = fold(parentCompany);
  if (!a || !b || a.includes(b) || b.includes(a)) return null;
  return `${brand} is owned by ${parentCompany}`;
}

/** "330 ml can of Coca-Cola: about $0.50, our guess". It is null when the item or the price is missing. */
export function guessLine(d: Pick<DetectResponse, "item" | "itemPriceUsd">): string | null {
  const { item, itemPriceUsd: price } = d;
  if (!item || price == null || !Number.isFinite(price) || price <= 0) return null;
  return `${item}: about ${usd(price)}, our guess`;
}

/** The scan history entry of a detection, or null when no stock matched. */
export function scanOf(d: Pick<DetectResponse, "brand" | "match">): { id: string; symbol: string; name: string; brand: string | null } | null {
  return d.match ? { id: d.match.id, symbol: d.match.symbol, name: d.match.name, brand: d.brand } : null;
}

/** Why `getUserMedia` failed: the user or the browser said no, or no camera works. */
export function cameraFailure(err: unknown): "denied" | "none" {
  const name = (err as { name?: unknown } | null)?.name;
  return name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError" ? "denied" : "none";
}

/** True for the errors where photo search cannot work now, so the name search comes first. */
export function searchFirst(code: ApiError["code"]): boolean {
  return code === "RATE_LIMITED" || code === "CONFIG_MISSING";
}

export const UNREADABLE: ApiError = { code: "INVALID_INPUT", message: "We could not read that photo. Try another one.", status: 0 };

export type CameraProblem = "denied" | "none" | "insecure";

export const CAMERA_COPY: Record<CameraProblem, { title: string; body: string }> = {
  denied: { title: "Camera is blocked", body: "You said no to the camera. Allow it in your browser settings, or find a brand another way." },
  none: { title: "No camera found", body: "No problem. Type a brand, use a photo, or tap a name below." },
  insecure: { title: "Camera needs a secure page", body: "The browser blocks the camera on this page. Type a brand, use a photo, or tap a name below." },
};

/** The names behind the three "Try" buttons. Each runs a name search and opens the first brand. Photos can replace them later. */
export const SAMPLES: ReadonlyArray<{ label: string; query: string; symbol: string }> = [
  { label: "Coca-Cola", query: "Coca-Cola", symbol: "KO" },
  { label: "McDonald's", query: "McDonald's", symbol: "MCD" },
  { label: "Apple", query: "Apple", symbol: "AAPL" },
];
