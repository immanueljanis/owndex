import bs58 from "bs58";

export const DAY_MS = 24 * 60 * 60 * 1000;

const RAW_AMOUNT = /^[1-9][0-9]*$/;
const U64_MAX = 18446744073709551615n;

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

/**
 * Runs `fn` over `items` with at most `limit` calls in flight, and returns the results in the order of `items`.
 * The first rejection rejects the whole call. Calls that already run are not cancelled, and no new call starts after the rejection.
 */
export async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let rejected = false;
  const worker = async () => {
    while (!rejected && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i]);
      } catch (err) {
        rejected = true;
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/**
 * The one rule for a raw token amount, the whole number of the smallest token units as text: digits only, from 1, with no leading zero,
 * and at most the u64 maximum. A wallet holding gives its `rawAmount` to a "Sell 100%" order only when it passes this rule,
 * which is the rule of the sell amount of a swap order.
 */
export function isRawAmount(value: unknown): value is string {
  return typeof value === "string" && RAW_AMOUNT.test(value) && BigInt(value) <= U64_MAX;
}
