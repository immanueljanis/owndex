import { ATTRIBUTION } from "./cg.ts";
import { AppError } from "./http.ts";
import type { Version, getBrand } from "./brand.ts";
import { USDC_MINT, USDC_UNITS, parseUsd, quote as jupiterQuote } from "./jupiter.ts";
import type { getMintInfo } from "./solana.ts";

export type BestPick = { mint: string; coinId: string; issuer: string; shares: number; outAmount: string };

export type BestResult = {
  usd: number;
  best: BestPick | null;
  others: BestPick[];
  saveUsd: number | null;
  refPriceUsd: number | null;
  attribution: typeof ATTRIBUTION;
};

const MAX_PRICE_DRIFT = 0.2;

function isNearReference(usd: number, shares: number, refPriceUsd: number): boolean {
  return Math.abs(usd / shares / refPriceUsd - 1) <= MAX_PRICE_DRIFT;
}

/**
 * Quotes one version and turns the output amount into shares: raw amount / 10 ** decimals * UI multiplier.
 * No route, a failed quote, a failed mint read or a result that is not a positive number of shares gives null.
 * A BUSY answer of the Jupiter quote budget is the exception: it passes on, because every later quote would fail too.
 */
async function toPick(
  version: Version,
  amount: bigint,
  deps: { quote: typeof jupiterQuote; getMintInfo: typeof getMintInfo },
): Promise<BestPick | null> {
  try {
    const result = await deps.quote({ inputMint: USDC_MINT, outputMint: version.mint, amount });
    if (result === null) return null;
    const { decimals, uiMultiplier } = await deps.getMintInfo(version.mint);
    const shares = (Number(result.outAmount) / 10 ** decimals) * uiMultiplier;
    if (!Number.isFinite(shares) || shares <= 0) return null;
    return { mint: version.mint, coinId: version.coinId, issuer: version.issuer, shares, outAmount: String(result.outAmount) };
  } catch (err) {
    if (err instanceof AppError && err.code === "BUSY") throw err;
    return null;
  }
}

/**
 * Picks the Solana version of a stock that gives the most shares for `amount` raw USDC, which is the lowest price per share.
 * `amount` comes from `parseUsd`, which owns the limits of 1 to 10000 USD, so `pickBest` checks nothing.
 * Only tradable versions are quoted, one after another, because the keyless Jupiter limit is 0.5 requests per second.
 * A version whose quote has no route or fails, or whose mint cannot be read, is left out and never fails the pick.
 * A BUSY answer of the Jupiter quote budget fails the pick with BUSY.
 * With a positive `refPriceUsd`, a version whose implied price `usd / shares` is more than 20 percent away from it is dropped,
 * because the unit of that token is not one share. `saveUsd` is the extra shares of the best pick over the second best,
 * valued at `refPriceUsd`. It is null with fewer than 2 picks or with no reference price.
 * `others` holds the remaining picks, most shares first.
 */
export async function pickBest(
  versions: Version[],
  amount: bigint,
  refPriceUsd: number | null,
  deps: { quote: typeof jupiterQuote; getMintInfo: typeof getMintInfo },
): Promise<BestResult> {
  const usd = Number(amount) / USDC_UNITS;
  const ref = refPriceUsd !== null && Number.isFinite(refPriceUsd) && refPriceUsd > 0 ? refPriceUsd : null;
  const picks: BestPick[] = [];
  for (const version of versions) {
    if (!version.tradable) continue;
    const pick = await toPick(version, amount, deps);
    if (pick && (ref === null || isNearReference(usd, pick.shares, ref))) picks.push(pick);
  }
  picks.sort((a, b) => b.shares - a.shares);
  const best = picks[0] ?? null;
  const second = picks[1];
  return {
    usd,
    best,
    others: picks.slice(1),
    saveUsd: best && second && ref !== null ? (best.shares - second.shares) * ref : null,
    refPriceUsd: ref,
    attribution: ATTRIBUTION,
  };
}

/**
 * Loads one brand and picks its best version for the USD amount `usdText`, the text of the `usd` query value.
 * The text is parsed with `parseUsd` first, so a bad amount throws INVALID_INPUT or AMOUNT_TOO_SMALL before the brand
 * load and before any quote or mint read. Then `getBrand` loads the brand (its errors pass on) and `pickBest` picks
 * with the parsed amount, so the amount is checked once.
 */
export async function getBest(
  id: string,
  usdText: string,
  deps: { getBrand: typeof getBrand; quote: typeof jupiterQuote; getMintInfo: typeof getMintInfo },
): Promise<BestResult> {
  const amount = parseUsd(usdText);
  const brand = await deps.getBrand(id);
  return pickBest(brand.versions, amount, brand.price.usd, deps);
}
