"use client";

import { useId, useState, type PointerEvent, type ReactNode } from "react";
import type { BrandResponse } from "@owndex/core/brand.ts";
import { CHART_H, CHART_W, chartOf, nearestPoint, shortDate, type ChartPoint } from "../../../lib/chart.ts";
import { pct, usd } from "../../../lib/format.ts";
import { periodChanges, rangeView, type RangeView } from "../../../lib/market-view.ts";
import { Spark } from "./Glance.tsx";
import type { MarketState } from "./hooks.ts";

/** The 1-year range as a thin track with a dot at the price now, the low and the high at its ends, and its place in words. */
function Range({ view }: { view: RangeView }) {
  return (
    <div className="bp-range">
      <p className="bp-range-k">
        1-year range <span>{view.word}</span>
      </p>
      <div className="bp-range-bar">
        <span>{view.low}</span>
        <i>
          <b style={{ left: `${view.at * 100}%` }} />
        </i>
        <span>{view.high}</span>
      </div>
    </div>
  );
}

/**
 * The top of the brand page, as two blocks of the page grid. The hero sits on the sky band: `children` (the name of the
 * brand), the price now and the change today. The chart card below overlaps the lower edge of the band and holds the one
 * price line of the last year (no candles, no range buttons); its color follows the year change. Under the line, the 1-year
 * range with the price now takes the place of the date axis, and the changes over 7 days (with its 7 day line), 30 days and
 * the year sit beside it. The range and the 30 day change come from the market data: a skeleton holds their place while it
 * loads, and the dates of the line show when it fails. A pointer on the line shows the price and the date of the nearest day
 * in place of the price now. Keyboard and screen reader users get the start and end of the line in its label. With fewer
 * than 2 usable points the card is not shown.
 */
export function PriceChart({ brand, market, children }: { brand: BrandResponse; market: MarketState; children: ReactNode }) {
  const gradient = `bp-fill-${useId().replace(/:/g, "")}`;
  const [at, setAt] = useState<ChartPoint | null>(null);
  const shape = chartOf(brand.chart1y, CHART_W, CHART_H, 10);
  const { day, year } = brand.answers.change;
  const up = year ? year.pct >= 0 : (shape?.up ?? true);
  const price = market.status === "ok" ? market.data.price : null;
  const range = rangeView(price?.range1y ?? null);
  const changes = periodChanges(brand.answers.change, price);
  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    setAt(shape && box.width > 0 ? nearestPoint(shape.points, ((event.clientX - box.left) / box.width) * CHART_W) : null);
  };
  return (
    <>
      <section className="bp-hero" aria-label={`${brand.name} price`}>
        <div className="bp-hero-in">
          {children}
          <div className="bp-now">
            <b className="bp-big">{usd(at ? at.usd : brand.price.usd)}</b>
            {at ? (
              <span className="bp-when">{shortDate(at.ts)}</span>
            ) : (
              <span className="bp-chg">{day !== null && <span className={`chg ${day >= 0 ? "up" : "dn"}`}>{pct(day)} today</span>}</span>
            )}
          </div>
        </div>
      </section>
      {shape && (
        <section className="bp-chart" aria-label="Price over the last year">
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
          <div className="bp-foot">
            {range ? (
              <Range view={range} />
            ) : market.status === "loading" ? (
              <div className="skel bp-range-sk" />
            ) : (
              <div className="bp-axis">
                <span>{shortDate(shape.first[0])}</span>
                <span>{shortDate(shape.last[0])}</span>
              </div>
            )}
            {changes.length > 0 && (
              <ul className="bp-pers" aria-label="Price changes">
                {changes.map((change) => (
                  <li key={change.label}>
                    <span>{change.label}</span>
                    <b className={change.up ? "up" : "dn"}>
                      {change.line && <Spark values={change.line} tone={change.up ? "up" : "dn"} className="bp-pers-line" />}
                      {change.text}
                    </b>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
    </>
  );
}
