"use client";

import { useId, useState, type PointerEvent } from "react";
import type { BrandResponse } from "@owndex/core/brand.ts";
import { CHART_H, CHART_W, chartOf, nearestPoint, shortDate, type ChartPoint } from "../../../lib/chart.ts";
import { monthYear, pct, usd } from "../../../lib/format.ts";

/**
 * The price block of the brand page: the price now, the change today and over the year, and the one price line of the last
 * year (no candles, no ranges). The line color follows the year change and the arrow text repeats it.
 * A pointer on the line shows the price and the date of the nearest day in place of the price now. Keyboard and screen
 * reader users get the start and end of the line in its label. With fewer than 2 usable points only the price shows.
 */
export function PriceChart({ brand }: { brand: BrandResponse }) {
  const gradient = `bp-fill-${useId().replace(/:/g, "")}`;
  const [at, setAt] = useState<ChartPoint | null>(null);
  const shape = chartOf(brand.chart1y, CHART_W, CHART_H, 10);
  const { day, year } = brand.answers.change;
  const up = year ? year.pct >= 0 : (shape?.up ?? true);
  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setAt(shape && box.width > 0 ? nearestPoint(shape.points, ((event.clientX - box.left) / box.width) * CHART_W) : null);
  };
  return (
    <section className="bp-price" aria-label="Price">
      <div className="bp-now">
        <b className="bp-big">{usd(at ? at.usd : brand.price.usd)}</b>
        {at ? (
          <span className="bp-when">{shortDate(at.ts)}</span>
        ) : (
          <span className="bp-chg">
            {day !== null && <span className={`chg ${day >= 0 ? "up" : "dn"}`}>{pct(day)} today</span>}
            {year && (
              <span className={`chg ${year.pct >= 0 ? "up" : "dn"}`}>
                {pct(year.pct)} {year.sinceTs === null ? "in 1 year" : `since ${monthYear(year.sinceTs)}`}
              </span>
            )}
          </span>
        )}
      </div>
      {shape && (
        <div className="bp-plot" onPointerMove={follow} onPointerDown={follow} onPointerLeave={() => setAt(null)}>
          <svg
            className={`bp-svg ${up ? "up" : "dn"}`}
            viewBox={`0 0 ${CHART_W} ${CHART_H}`}
            preserveAspectRatio="none"
            role="img"
            aria-label={`Price over the last year: from ${usd(shape.first[1])} on ${shortDate(shape.first[0])} to ${usd(shape.last[1])} on ${shortDate(shape.last[0])}`}
          >
            <defs>
              <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="currentColor" stopOpacity=".14" />
                <stop offset="1" stopColor="currentColor" stopOpacity="0" />
              </linearGradient>
            </defs>
            <path d={shape.area} fill={`url(#${gradient})`} />
            <path d={shape.line} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </svg>
          {at && <span className="bp-guide" style={{ left: `${(at.x / CHART_W) * 100}%` }} aria-hidden="true" />}
          {at && (
            <span className={`bp-dot ${up ? "up" : "dn"}`} style={{ left: `${(at.x / CHART_W) * 100}%`, top: `${(at.y / CHART_H) * 100}%` }} aria-hidden="true" />
          )}
        </div>
      )}
      {shape && (
        <div className="bp-axis">
          <span>{shortDate(shape.first[0])}</span>
          <span>{shortDate(shape.last[0])}</span>
        </div>
      )}
    </section>
  );
}
