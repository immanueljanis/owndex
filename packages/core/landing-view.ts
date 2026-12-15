import type { BrandKey } from "./landing-brands.ts";
import type { BrandAnswers, BrandData, LiquidityLevel } from "./brand.ts";

/**
 * The figures of the brand page answers that need no Jupiter quote: the price changes, what a past stake is worth now, and
 * what other people do. The landing page words them as the brand page does.
 */
export type CardAnswers = Pick<BrandAnswers, "change" | "ifBought" | "people">;

/**
 * The numbers of one brand that the landing page shows. All of them come from CoinGecko through `getBrand`.
 * `answers` is optional because a web service may read an API service of an older version, which sends none.
 */
export type BrandCard = {
  id: string;
  name: string;
  symbol: string;
  price: number;
  change24hPct: number | null;
  change1yPct: number | null;
  series: number[];
  level: LiquidityLevel;
  answers?: CardAnswers;
};

/** The brands of the landing page that show live numbers. A brand that failed to load is null. */
export type Live = Record<BrandKey, BrandCard | null>;

const SERIES_POINTS = 52;

/** Keeps at most `max` values, evenly spread, and always keeps the last value. */
export function downsample(values: number[], max: number): number[] {
  if (values.length <= max || max < 2) return values;
  const last = values.length - 1;
  return Array.from({ length: max }, (_, i) => values[Math.round((i * last) / (max - 1))]);
}

/** Maps brand data to the landing card. A brand without a price gives null, so the page hides its numbers. */
export function brandCard(data: BrandData): BrandCard | null {
  const price = data.price.usd;
  if (price === null || !Number.isFinite(price)) return null;
  return {
    id: data.id,
    name: data.name,
    symbol: data.symbol,
    price,
    change24hPct: data.price.change24hPct,
    change1yPct: data.price.change1yPct,
    series: downsample(
      data.chart1y.map(([, usd]) => usd),
      SERIES_POINTS,
    ),
    level: data.liquidity.level,
  };
}

/**
 * Turns a series into the SVG path of a line and of the area under it, inside a `width` by `height` box with `pad` space above and below.
 * `end` is the last point of the line in box units, for a mark drawn over the chart.
 * Fewer than 2 values give null. A flat series draws a line in the middle.
 */
export function sparkPath(values: number[], width: number, height: number, pad = 3): { line: string; area: string; end: { x: number; y: number } } | null {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const span = Math.max(...values) - min;
  const step = width / (values.length - 1);
  const y = (v: number) => (span === 0 ? height / 2 : height - pad - ((v - min) / span) * (height - 2 * pad));
  const line = values.map((v, i) => `${i === 0 ? "M" : "L"}${(i * step).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  return { line, area: `${line} L${width} ${height} L0 ${height} Z`, end: { x: width, y: y(values[values.length - 1]) } };
}

const EASE_WORDS: Record<LiquidityLevel, string> = { easy: "Yes", ok: "Mostly", hard: "Not really", none: "No" };

/** The plain word for "is it easy to sell?". */
export function easeWord(level: LiquidityLevel): string {
  return EASE_WORDS[level];
}

/** Limits a number to the range 0 to 1. */
export function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

/** The hero story step, 0 to 4, for a scroll progress `p` of 0 to 1. */
export function storyStep(p: number): number {
  if (p < 0.32) return 0;
  if (p < 0.48) return 1;
  if (p < 0.64) return 2;
  return p < 0.82 ? 3 : 4;
}

const STORY_AT = [0.25, 0.4, 0.56, 0.73, 0.91];

/** The scroll progress, 0 to 1, in the middle of story step `k`. Step 0 starts after the caption fades in at 0.18. A step out of range gives the nearest step. */
export function storyAt(k: number): number {
  return STORY_AT[Math.min(STORY_AT.length - 1, Math.max(0, Math.round(k)))];
}

/** The brand wall step, 0 to 2, for a scroll progress `p` of 0 to 1. */
export function wallStep(p: number): number {
  return Math.min(2, Math.floor(clamp01(p) * 3));
}
