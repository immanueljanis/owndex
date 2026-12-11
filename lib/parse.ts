import bs58 from "bs58";

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * An id that goes into a request path: 1 to 100 characters of a-z, 0-9 and dash. It is the shape of a brand id and of an issuer id.
 */
export const SLUG_ID = /^[a-z0-9-]{1,100}$/;

/**
 * True for a plain object. An array and null are not records.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Returns the value when it is a non-empty string, else null.
 */
export function toText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Reads a CoinGecko number, which arrives as a number or as a numeric string.
 * It returns null for null, undefined, empty text, any other type and any value that is not finite.
 */
export function toNumber(value: unknown): number | null {
  if ((typeof value !== "number" && typeof value !== "string") || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * The one shared Solana address check: base58 text that decodes to exactly 32 bytes.
 * It does not test the curve, so mints and program derived addresses pass.
 * The length check runs first, so a long string never reaches the decoder.
 */
export function isSolanaAddress(s: string): boolean {
  if (typeof s !== "string" || s.length < 32 || s.length > 44) return false;
  try {
    return bs58.decode(s).length === 32;
  } catch {
    return false;
  }
}
