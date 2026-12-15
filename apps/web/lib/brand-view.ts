import type { BestResult } from "@owndex/core/best.ts";
import type { BrandAnswers, BrandData } from "@owndex/core/brand.ts";
import { amount, count, monthYear, pct, shortUsd, usd } from "./format.ts";

/** One price change with its label. The arrow in `text` carries the sign, so the color is never the only cue. */
export type Change = { label: string; text: string; up: boolean };

/** The changes of answer 1 over 24 hours, 7 days and 1 year, or since the month of the first chart point. A null change is left out. */
export function changesOf(change: BrandAnswers["change"]): Change[] {
  const { year } = change;
  const rows: Array<[string, number | null]> = [
    ["24 hours", change.day],
    ["7 days", change.week],
    [year && year.sinceTs !== null ? `Since ${monthYear(year.sinceTs)}` : "1 year", year?.pct ?? null],
  ];
  return rows.flatMap(([label, value]) => (value === null ? [] : [{ label, text: pct(value), up: value >= 0 }]));
}

/** Answer 2: what the stake put in then is worth now. `when` is "One year ago" or "Since Jul 2025". */
export type IfBoughtAnswer = { when: string; nowUsd: number; text: string; up: boolean };

export function ifBoughtOf(answer: BrandAnswers["ifBought"]): IfBoughtAnswer | null {
  if (!answer) return null;
  return {
    when: answer.sinceTs === null ? "One year ago" : `Since ${monthYear(answer.sinceTs)}`,
    nowUsd: answer.valueUsd,
    text: `${usd(answer.stakeUsd)} then is ${usd(answer.valueUsd)} today.`,
    up: answer.up,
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

const EASY_TITLES = ["Not tradable", "Hard to trade right now", "OK for small amounts", "Easy to buy and sell"] as const;

/** Answer 4 in plain words, one title per level. */
export function easyOf(easy: BrandAnswers["easy"]): EasyAnswer {
  const detail = easy.reserveUsd !== null ? `About ${shortUsd(easy.reserveUsd)} is ready to trade on Solana.` : "There is nothing to trade on Solana right now.";
  return { level: easy.level, title: EASY_TITLES[easy.level], detail };
}

/** Answer 5. A line with no data is null and the card leaves it out. */
export type PeopleAnswer = {
  holders: { text: string; trend: { text: string; tone: "up" | "dn" | "flat" } | null } | null;
  traders: string | null;
};

/** Answer 5 in plain words. `name` is the brand name of the traders line. */
export function peopleOf(name: string, people: BrandAnswers["people"]): PeopleAnswer {
  const { holders, holdersChange7d: diff, perpsVolume24hUsd } = people;
  let line: PeopleAnswer["holders"] = null;
  if (holders !== null) {
    if (holders <= 0) line = { text: "No one holds it on Solana yet.", trend: null };
    else {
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
  const traders = perpsVolume24hUsd !== null ? `Traders moved ${shortUsd(perpsVolume24hUsd)} on ${name} bets today.` : null;
  return { holders: line, traders };
}

/** The sticky offset of the laptop rail under the top bar, and the space it keeps above the lower edge of the viewport, in px. */
export const RAIL_TOP = 96;
export const RAIL_GAP = 16;

/**
 * The sticky `top` of the laptop rail (the order panel and the question box) for a viewport and a rail height in px. A rail
 * that fits under the top bar sticks there as one unit. A taller rail sticks by its lower edge, so its last part never goes
 * out of reach and the rail never jumps when it grows, for example when an answer shows.
 */
export function railTop(viewportPx: number, railPx: number): number {
  return Math.min(RAIL_TOP, viewportPx - railPx - RAIL_GAP);
}
