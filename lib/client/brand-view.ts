import type { BestResult } from "../best.ts";
import type { BrandData, IfBought } from "../brand.ts";
import { amount, count, monthYear, pct, shortUsd, usd } from "./format.ts";

export const STAKE_USD = 10;

/** One price change with its label. The arrow in `text` carries the sign, so the color is never the only cue. */
export type Change = { label: string; text: string; up: boolean };

/**
 * The 1-year change of a brand with its label.
 * A brand with less than a year of data has no 1-year change, so the change since the first chart point stands in for it.
 * Null when neither exists.
 */
export function yearChange(brand: Pick<BrandData, "price" | "ifBought">): { pct: number; label: string } | null {
  const { change1yPct } = brand.price;
  if (change1yPct !== null && Number.isFinite(change1yPct)) return { pct: change1yPct, label: "1 year" };
  const from = brand.ifBought;
  if (from && from.sinceFirstPoint && from.fromUsd > 0 && Number.isFinite(from.nowUsd)) {
    return { pct: (from.nowUsd / from.fromUsd - 1) * 100, label: `Since ${monthYear(from.fromTs)}` };
  }
  return null;
}

/** The changes of answer 1 over 24 hours, 7 days and 1 year. A change with no data is left out. */
export function changesOf(brand: Pick<BrandData, "price" | "ifBought">): Change[] {
  const year = yearChange(brand);
  const rows: Array<[string, number | null]> = [
    ["24 hours", brand.price.change24hPct],
    ["7 days", brand.price.change7dPct],
    [year?.label ?? "1 year", year?.pct ?? null],
  ];
  return rows.flatMap(([label, value]) => (value === null || !Number.isFinite(value) ? [] : [{ label, text: pct(value), up: value >= 0 }]));
}

/** Answer 2: what $10 put in then is worth now. `when` is "One year ago" or "Since Jul 2025". */
export type IfBoughtAnswer = { when: string; nowUsd: number; text: string; up: boolean };

export function ifBoughtOf(from: IfBought | null): IfBoughtAnswer | null {
  if (!from || !(from.fromUsd > 0) || !Number.isFinite(from.nowUsd) || from.nowUsd < 0) return null;
  const nowUsd = (STAKE_USD * from.nowUsd) / from.fromUsd;
  return {
    when: from.sinceFirstPoint ? `Since ${monthYear(from.fromTs)}` : "One year ago",
    nowUsd,
    text: `${usd(STAKE_USD)} then is ${usd(nowUsd)} today.`,
    up: nowUsd >= STAKE_USD,
  };
}

/** Answer 3. `rows` lists every version that gives shares for the amount, the best first. */
export type BestAnswer = {
  headline: string;
  detail: string | null;
  rows: Array<{ issuer: string; shares: string; best: boolean }>;
};

/**
 * Answer 3 from the best pick of the chosen amount. Null means hide the card:
 * no tradable version, no answer yet, or no version with a price for this amount.
 * A saving under one cent is worded "less than $0.01", never "$0.00".
 */
export function bestOf(brand: Pick<BrandData, "tradable" | "symbol">, result: BestResult | null): BestAnswer | null {
  if (!brand.tradable || !result || !result.best) return null;
  const { best, others } = result;
  const headline = `${best.issuer} gives you the most ${brand.symbol} for ${usd(result.usd)}.`;
  const rows = [best, ...others].map((pick, i) => ({ issuer: pick.issuer, shares: `${amount(pick.shares)} ${brand.symbol}`, best: i === 0 && others.length > 0 }));
  if (others.length === 0) return { headline, detail: "Only one version trades on Solana.", rows };
  const save = result.saveUsd;
  const detail = save !== null && save > 0 ? `That is ${save >= 0.01 ? usd(save) : "less than $0.01"} more than with ${others[0].issuer}.` : null;
  return { headline, detail, rows };
}

/** Answer 4. `level` is 0 to 3 and drives the meter. */
export type EasyAnswer = { level: 0 | 1 | 2 | 3; title: string; detail: string };

const EASY_WORDS = {
  easy: { level: 3, title: "Easy to buy and sell" },
  ok: { level: 2, title: "OK for small amounts" },
  hard: { level: 1, title: "Hard to trade right now" },
  none: { level: 0, title: "Not tradable" },
} as const;

/** Answer 4 in plain words. A brand that no version can trade counts as not tradable, whatever its pool size. */
export function easyOf(brand: Pick<BrandData, "tradable" | "liquidity">): EasyAnswer {
  const words = EASY_WORDS[brand.tradable ? brand.liquidity.level : "none"];
  const ready = brand.liquidity.reserveUsd;
  const detail = words.level > 0 && ready > 0 ? `About ${shortUsd(ready)} is ready to trade on Solana.` : "There is nothing to trade on Solana right now.";
  return { ...words, detail };
}

/** Answer 5. A line with no data is null and the card leaves it out. */
export type PeopleAnswer = {
  holders: { text: string; trend: { text: string; tone: "up" | "dn" | "flat" } | null } | null;
  traders: string | null;
};

export function peopleOf(brand: Pick<BrandData, "name" | "people">): PeopleAnswer {
  const { holders, holders7dAgo, perpsVolume24hUsd } = brand.people;
  let line: PeopleAnswer["holders"] = null;
  if (holders !== null && Number.isFinite(holders)) {
    if (holders <= 0) line = { text: "No one holds it on Solana yet.", trend: null };
    else {
      const diff = holders7dAgo !== null && Number.isFinite(holders7dAgo) ? holders - holders7dAgo : null;
      const trend =
        diff === null
          ? null
          : diff > 0
            ? { text: `▲ ${count(diff)} this week`, tone: "up" as const }
            : diff < 0
              ? { text: `▼ ${count(-diff)} this week`, tone: "dn" as const }
              : { text: "No change this week", tone: "flat" as const };
      line = { text: `${count(holders)} ${holders === 1 ? "person holds" : "people hold"} it`, trend };
    }
  }
  const traders = perpsVolume24hUsd !== null && perpsVolume24hUsd > 0 ? `Traders moved ${shortUsd(perpsVolume24hUsd)} on ${brand.name} bets today.` : null;
  return { holders: line, traders };
}
