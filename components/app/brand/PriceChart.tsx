import { useId } from "react";
import type { BrandData } from "../../../lib/brand.ts";
import { CHART_H, CHART_W, chartOf, shortDate } from "../../../lib/client/chart.ts";
import { pct, usd } from "../../../lib/client/format.ts";
import { yearChange } from "../../../lib/client/brand-view.ts";

/**
 * The one price line of the last year: no candles, no ranges. The color follows the 1-year change and the arrow text repeats it.
 * With fewer than 2 usable points the card is not shown.
 */
export function PriceChart({ brand }: { brand: BrandData }) {
  const gradient = `bp-fill-${useId().replace(/:/g, "")}`;
  const shape = chartOf(brand.chart1y);
  if (!shape) return null;
  const year = yearChange(brand);
  const up = year ? year.pct >= 0 : shape.up;
  const { first, last } = shape;
  return (
    <section className="tr-card bp-chart" aria-labelledby="bp-chart-title">
      <div className="bp-chart-head">
        <h2 id="bp-chart-title">Price over the last year</h2>
        {year && (
          <span className={`chg ${up ? "up" : "dn"}`}>
            {pct(year.pct)} {year.label === "1 year" ? "in 1 year" : year.label.replace(/^Since/, "since")}
          </span>
        )}
      </div>
      <svg
        className={`bp-svg ${up ? "up" : "dn"}`}
        viewBox={`0 0 ${CHART_W} ${CHART_H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Price line from ${usd(first[1])} on ${shortDate(first[0])} to ${usd(last[1])} on ${shortDate(last[0])}`}
      >
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity=".16" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={shape.area} fill={`url(#${gradient})`} />
        <path d={shape.line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="bp-axis">
        <span>
          {shortDate(first[0])} <b>{usd(first[1])}</b>
        </span>
        <span>
          {shortDate(last[0])} <b>{usd(last[1])}</b>
        </span>
      </div>
    </section>
  );
}
