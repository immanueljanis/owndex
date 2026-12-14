import type { BrandResponse } from "../brand.ts";

/**
 * Keeps what a user types in the amount box: digits and one dot, at most 6 digits before the dot and 2 after it.
 * Thus the text is always a plain decimal that `/api/best` accepts.
 */
export function cleanAmount(raw: string): string {
  const [whole = "", ...rest] = raw.replace(/[^0-9.]/g, "").split(".");
  const head = whole.slice(0, 6);
  return rest.length === 0 ? head : `${head}.${rest.join("").slice(0, 2)}`;
}

/** The result of the amount check: the amount when it is valid, or the message to show under the box. */
export type AmountCheck = { usd: number | null; message: string | null };

/** Checks the amount box against `order`, the buy limits that `/api/brand/{id}` sends. Text that is not a full amount yet has no message. */
export function checkAmount(text: string, order: BrandResponse["order"]): AmountCheck {
  if (!/^\d*\.?\d{0,2}$/.test(text) || !/\d/.test(text)) return { usd: null, message: null };
  const n = Number(text);
  if (n < order.minUsd) return { usd: null, message: `The smallest amount is $${order.minUsd.toLocaleString("en-US")}.` };
  if (n > order.maxUsd) return { usd: null, message: `The most you can buy at once is $${order.maxUsd.toLocaleString("en-US")}.` };
  return { usd: n, message: null };
}
