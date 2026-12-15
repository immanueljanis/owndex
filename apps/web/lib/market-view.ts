import type { BrandAnswers } from "@owndex/core/brand.ts";
import { easeWord } from "@owndex/core/landing-view.ts";
import type { HoldingNote, IssuerCard, MarketView, PriceContext, VersionMarket } from "@owndex/core/market.ts";
import type { CompanyProfile, ProfileProduct } from "@owndex/core/profile.ts";
import { count, monthYear, pct, shortUsd, usd } from "./format.ts";

/** Where the price now sits in its 1-year range: `at` is 0 at the low and 1 at the high. `word` says it in plain words. */
export type RangeView = { at: number; word: string; low: string; high: string };

/**
 * The 1-year range in plain words: above two thirds of the range is "Near its 1-year high", below one third "Near its 1-year
 * low", and between them "Mid-range for the year". A range with no width puts the price in the middle.
 */
export function rangeView(range: PriceContext["range1y"]): RangeView | null {
  if (!range) return null;
  const span = range.highUsd - range.lowUsd;
  const at = span > 0 ? Math.min(1, Math.max(0, (range.nowUsd - range.lowUsd) / span)) : 0.5;
  const word = at > 2 / 3 ? "Near its 1-year high" : at < 1 / 3 ? "Near its 1-year low" : "Mid-range for the year";
  return { at, word, low: usd(range.lowUsd), high: usd(range.highUsd) };
}

/** The year change under the chart. */
export type PeriodChange = { label: string; text: string; up: boolean };

/** The change over the year (or since the month of the first chart point), the one change under the 1-year chart. */
export function yearChange(year: BrandAnswers["change"]["year"]): PeriodChange | null {
  if (!year) return null;
  return { label: year.sinceTs !== null ? `Since ${monthYear(year.sinceTs)}` : "1 year", text: pct(year.pct, 1), up: year.pct >= 0 };
}

/** The version that Owndex buys for the amount: the version of the best pick, else the most liquid one. Null without data. */
export function boughtVersion(market: Pick<MarketView, "versions"> | null, bestMint: string | null): VersionMarket | null {
  if (!market) return null;
  return market.versions.find((v) => v.mint === bestMint) ?? market.versions[0] ?? null;
}

/**
 * The one line on what the token is. A token whose issuer claims a 1:1 backing is "backed 1:1 by a real share"; any other
 * token "follows the price" of the stock. Reinvested dividends add one sentence. `sign` is the sign between the token and the
 * share in the picture: "=" for a 1:1 backing, "≈" otherwise.
 */
export function holdingLine(note: HoldingNote, name: string): { symbol: string; text: string; sign: "=" | "≈" } {
  const symbol = note.symbol ?? "This token";
  const first = note.backed ? `Backed 1:1 by a real ${name} share, so it moves with the stock.` : `Follows the price of ${name} stock, without a share behind it.`;
  return { symbol, text: note.dividends ? `${first} Dividends are reinvested.` : first, sign: note.backed ? "=" : "≈" };
}

/** The size of an issuer in one line: "$1B held in 906 tokens". Null when the issuer gives no market cap. */
export function issuerSize(issuer: IssuerCard): string | null {
  if (issuer.marketCapUsd === null || !(issuer.marketCapUsd > 0)) return null;
  const tokens = issuer.tokens > 0 ? ` in ${count(issuer.tokens)} ${issuer.tokens === 1 ? "token" : "tokens"}` : "";
  return `${shortUsd(issuer.marketCapUsd)} held${tokens}`;
}

/**
 * The products of a profile. A profile cached before products existed has only `knownFor` names: each becomes a product with
 * no line and no logo, so it still shows.
 */
/**
 * The logo slug of each "Known for" product, in order, or null. A slug shows once: a later product with the same slug, for
 * example a product that uses the company's own mark, shows no logo, so the same logo never repeats in one row.
 */
export function knownForLogos(products: ProfileProduct[]): (string | null)[] {
  const seen = new Set<string>();
  return products.map(({ slug }) => {
    if (!slug || seen.has(slug)) return null;
    seen.add(slug);
    return slug;
  });
}

export function productsOf(profile: Pick<CompanyProfile, "knownFor"> & { products?: ProfileProduct[] }): ProfileProduct[] {
  return Array.isArray(profile.products) ? profile.products : profile.knownFor.map((name) => ({ name, about: null, slug: null }));
}

const LEVELS = ["none", "hard", "ok", "easy"] as const;

/**
 * The "easy to sell?" tile: the word of the landing page for the level, the meter level, and a caption. With a price impact
 * for a version that trades, the caption says what buy moves the price 2 %; else it says how much is ready to trade.
 */
export function easeTile(easy: BrandAnswers["easy"], cost: number | null): { value: string; level: 0 | 1 | 2 | 3; caption: string } {
  const caption =
    easy.level > 0 && cost !== null && cost > 0
      ? `A ${shortUsd(cost)} buy moves the price 2%`
      : easy.reserveUsd !== null
        ? `About ${shortUsd(easy.reserveUsd)} is ready to trade`
        : "Nothing to trade on Solana now";
  return { value: easeWord(LEVELS[easy.level]), level: easy.level, caption };
}

/** The "a year ago" tile: the label, the value now, and the lengths of the two bars (0 to 1) on one scale. */
export type PastTile = { label: string; value: string; stake: number; now: number; up: boolean };

/** What the stake put in a year ago, or at the first chart point, is worth now. No answer gives null. */
export function pastTile(past: BrandAnswers["ifBought"]): PastTile | null {
  if (!past) return null;
  const top = Math.max(past.stakeUsd, past.valueUsd);
  const when = past.sinceTs === null ? "a year ago" : `in ${monthYear(past.sinceTs)}`;
  return { label: `$${past.stakeUsd} ${when}`, value: usd(past.valueUsd), stake: past.stakeUsd / top, now: past.valueUsd / top, up: past.up };
}

/** One row of "More numbers". `line` is a small line drawn beside the value; `tip` explains the label. */
export type MoreRow = { label: string; value: string; line?: number[]; tip?: string };

/**
 * The rows behind "More numbers": the holders on Solana (a count of several versions counts a wallet that holds two of them
 * twice, and the tip says so), the traders today, the money held in the tokens with its line, the 200 day change, the buy and
 * sell gap and the venues of the version that Owndex buys, and the bets of traders. A row with no data is left out.
 */
export function moreRows(people: BrandAnswers["people"], market: MarketView, version: VersionMarket | null): MoreRow[] {
  const rows: MoreRow[] = [];
  const holders = market.adoption.holders;
  if (holders) {
    const tip = holders.versions > 1 ? `Adds up ${holders.versions} versions on Solana, so one wallet that holds two of them counts twice.` : null;
    rows.push({ label: "Holders on Solana", value: count(holders.count), ...(tip ? { tip } : {}) });
  }
  const activity = market.activity;
  if (activity && activity.buys + activity.sells > 0) rows.push({ label: "Traders today", value: count(activity.traders) });
  const caps = market.adoption.marketCap;
  if (caps) rows.push({ label: `Held as tokens, since ${monthYear(caps.fromTs)}`, value: shortUsd(caps.values[caps.values.length - 1]), line: caps.values });
  if (market.price.change200dPct !== null) rows.push({ label: "Change over 200 days", value: pct(market.price.change200dPct, 1) });
  const impact = version?.impact;
  if (impact && impact.spreadPct !== null) rows.push({ label: "Gap between buy and sell price", value: `${impact.spreadPct.toFixed(2)}%` });
  if (impact) {
    const solana = impact.solanaVenues.length > 0 ? `, ${impact.solanaVenues.length} on Solana` : "";
    rows.push({ label: "Traded on", value: `${count(impact.venueCount)} ${impact.venueCount === 1 ? "venue" : "venues"}${solana}` });
  }
  if (people.perpsVolume24hUsd !== null) rows.push({ label: "Bets on its price today", value: shortUsd(people.perpsVolume24hUsd) });
  if (people.perpsOpenInterestUsd !== null) rows.push({ label: "Open bets now", value: shortUsd(people.perpsOpenInterestUsd) });
  return rows;
}
