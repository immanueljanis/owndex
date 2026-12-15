import type { BrandResponse } from "@owndex/core/brand.ts";

/**
 * The result of the amount check. `usd` is the value for the price lookup. `amount` is the same value as the plain decimal text
 * that `/api/swap/order` accepts (no leading zero, a dot, at most 2 decimals), so the order never goes through a number.
 * `message` is the text to show under the box. All three are null for text that is not a full amount yet.
 */
export type AmountCheck = { usd: number | null; amount: string | null; message: string | null };

export const NOT_AN_AMOUNT = "Type the amount in numbers only, like 5 or 12.50.";
export const TOO_MANY_DECIMALS = "Use at most 2 decimals, like 12.50.";

const NONE: AmountCheck = { usd: null, amount: null, message: null };
const AMOUNT_TEXT = /^(\d*)(?:[.,](\d*))?$/;

/**
 * Checks the text of the amount box against `order`, the buy limits that `/api/brand/{id}` sends. The text is never changed:
 * one dot or one comma is the decimal separator. A sign, an exponent, a second separator, a letter or more than 2 decimals
 * gives a message and no amount, so no order can start. Text with no digit yet gives no message.
 */
export function checkAmount(text: string, order: BrandResponse["order"]): AmountCheck {
  const match = AMOUNT_TEXT.exec(text.trim());
  if (!match) return { ...NONE, message: NOT_AN_AMOUNT };
  const [, whole, decimals = ""] = match;
  if (whole === "" && decimals === "") return NONE;
  if (decimals.length > 2) return { ...NONE, message: TOO_MANY_DECIMALS };
  const amount = (whole.replace(/^0+(?=\d)/, "") || "0") + (decimals ? `.${decimals}` : "");
  const usd = Number(amount);
  if (usd < order.minUsd) return { ...NONE, message: `The smallest amount is $${order.minUsd.toLocaleString("en-US")}.` };
  if (usd > order.maxUsd) return { ...NONE, message: `The most you can buy at once is $${order.maxUsd.toLocaleString("en-US")}.` };
  return { usd, amount, message: null };
}
