export const CHART_W = 320;
export const CHART_H = 120;

/** One drawn point: its place in the view box (`x`, `y`) and its data (`ts` in ms, `usd`). */
export type ChartPoint = { x: number; y: number; ts: number; usd: number };

/**
 * The SVG shapes of the 1-year line. `first` and `last` are the end points, for the date labels. `points` are the drawn
 * points, oldest first, for the price under the pointer.
 */
export type ChartShape = { line: string; area: string; up: boolean; first: [number, number]; last: [number, number]; points: ChartPoint[] };

/**
 * Turns daily points into an SVG line and a closed area under it.
 * X is the time between the first and last point. Y is the price between the lowest and highest point,
 * with `pad` of room above and below. A flat line sits in the middle. Points that are not finite are dropped.
 * Fewer than 2 points with different times give null, so the page shows no chart.
 */
export function chartOf(points: Array<[number, number]>, width = CHART_W, height = CHART_H, pad = 6): ChartShape | null {
  const clean = points.filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v)).sort((a, b) => a[0] - b[0]);
  const first = clean[0];
  const last = clean[clean.length - 1];
  if (!first || !last || last[0] <= first[0]) return null;
  const prices = clean.map(([, v]) => v);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  const x = (t: number) => ((t - first[0]) / (last[0] - first[0])) * width;
  const y = (v: number) => (high === low ? height / 2 : pad + ((high - v) / (high - low)) * (height - 2 * pad));
  const line = clean.map(([t, v], i) => `${i === 0 ? "M" : "L"}${x(t).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const drawn = clean.map(([t, v]) => ({ x: x(t), y: y(v), ts: t, usd: v }));
  return { line, area: `${line} L${width} ${height} L0 ${height}Z`, up: last[1] >= first[1], first, last, points: drawn };
}

/** The drawn point nearest to `x` in the view box, for the price under the pointer. Null for an empty list. */
export function nearestPoint(points: ChartPoint[], x: number): ChartPoint | null {
  let best: ChartPoint | null = null;
  for (const point of points) if (best === null || Math.abs(point.x - x) < Math.abs(best.x - x)) best = point;
  return best;
}

/** A date for the chart ends: `Dec 14, 2025`. */
export function shortDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
