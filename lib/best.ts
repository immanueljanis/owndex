import { AppError } from "./http.ts";
import { ATTRIBUTION } from "./cg.ts";
import type { Version } from "./brand.ts";
import { USDC_MINT, quote as jupiterQuote } from "./jupiter.ts";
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

const MIN_USD = 1;
const MAX_USD = 10000;
const USDC_UNITS = 1e6;
const MAX_PRICE_DRIFT = 0.2;

function toRawUsdc(usd: number): bigint {
  if (!Number.isFinite(usd)) throw new AppError("INVALID_INPUT", "usd must be a number");
  if (usd < MIN_USD) throw new AppError("AMOUNT_TOO_SMALL", `usd must be at least ${MIN_USD}`);
  if (usd > MAX_USD) throw new AppError("INVALID_INPUT", `usd must be at most ${MAX_USD}`);
  return BigInt(Math.round(usd * USDC_UNITS));
}

function isNearReference(usd: number, shares: number, refPriceUsd: number): boolean {
  return Math.abs(usd / shares / refPriceUsd - 1) <= MAX_PRICE_DRIFT;
}

/**
 * Quotes one version and turns the output amount into shares: raw amount / 10 ** decimals * UI multiplier.
 * No route, a failed quote, a failed mint read or a result that is not a positive number of shares gives null.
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
  } catch {
    return null;
  }
}

/**
 * Picks the Solana version of a stock that gives the most shares for `usd`, which is the lowest price per share.
 * `usd` must be a finite number from 1 to 10000: a smaller amount throws AMOUNT_TOO_SMALL, anything else throws INVALID_INPUT.
 * Only tradable versions are quoted, one after another, because the keyless Jupiter limit is 0.5 requests per second.
 * A version whose quote has no route or fails, or whose mint cannot be read, is left out and never fails the pick.
 * With a positive `refPriceUsd`, a version whose implied price `usd / shares` is more than 20 percent away from it is dropped,
 * because the unit of that token is not one share. `saveUsd` is the extra shares of the best pick over the second best,
 * valued at `refPriceUsd`. It is null with fewer than 2 picks or with no reference price.
 * `others` holds the remaining picks, most shares first.
 */
export async function pickBest(
  versions: Version[],
  usd: number,
  refPriceUsd: number | null,
  deps: { quote: typeof jupiterQuote; getMintInfo: typeof getMintInfo },
): Promise<BestResult> {
  const amount = toRawUsdc(usd);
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
