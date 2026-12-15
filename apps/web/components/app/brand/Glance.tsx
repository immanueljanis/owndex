"use client";

import type { ReactNode } from "react";
import type { BrandResponse } from "@owndex/core/brand.ts";
import { sparkPath } from "@owndex/core/landing-view.ts";
import type { VersionMarket } from "@owndex/core/market.ts";
import { easeTile, moreRows, pastTile } from "../../../lib/market-view.ts";
import type { MarketState } from "./hooks.ts";
import { Tip } from "./Tip.tsx";

const SPARK_W = 120;
const SPARK_H = 28;

/**
 * A word-sized line with no axis: the area under it, the line and a dot on the last value. `tone` picks the color: blue for
 * a count, green or red for a price. Fewer than 2 values draw nothing.
 */
export function Spark({ values, tone = "blue", className = "" }: { values: number[]; tone?: "blue" | "up" | "dn"; className?: string }) {
  const path = sparkPath(values, SPARK_W, SPARK_H, 3);
  if (!path) return null;
  return (
    <svg className={`spark ${tone} ${className}`.trim()} viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={path.area} className="spark-a" />
      <path d={path.line} className="spark-l" vectorEffect="non-scaling-stroke" />
      <path d={`M${path.end.x} ${path.end.y}h0`} className="spark-e" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Tile({ label, value, caption, children }: { label: ReactNode; value: string; caption: ReactNode; children?: ReactNode }) {
  return (
    <li className="gl-tile">
      <p className="gl-k">{label}</p>
      <p className="gl-v">{value}</p>
      <div className="gl-fig">{children}</div>
      {caption && <p className="gl-c">{caption}</p>}
    </li>
  );
}

/**
 * The brand at a glance, under the chart: two tiles a beginner can act on, what $10 put in a year ago is worth and how easy
 * it is to sell. "More numbers" holds the rest, the on-chain counts included, once the market data loads.
 * Green and red only mean the price went up or down.
 */
export function Glance({ brand, market, version }: { brand: BrandResponse; market: MarketState; version: VersionMarket | null }) {
  const data = market.status === "ok" ? market.data : null;
  const ease = easeTile(brand.answers.easy, version?.impact?.costUp2PctUsd ?? null);
  const past = pastTile(brand.answers.ifBought);
  const more = data ? moreRows(brand.answers.people, data, version) : [];
  return (
    <section className="bp-sec gl" aria-label={`${brand.name} at a glance`}>
      <ul className="gl-tiles">
        {past && (
          <Tile label={past.label} value={past.value} caption="Past results do not tell you what comes next.">
            <div className="gl-bars" aria-hidden="true">
              <i style={{ width: `${past.stake * 100}%` }} />
              <i className={past.up ? "up" : "dn"} style={{ width: `${past.now * 100}%` }} />
            </div>
          </Tile>
        )}
        <Tile label="Easy to sell?" value={ease.value} caption={ease.caption}>
          <div className={`meter gl-meter l${ease.level}`} aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
        </Tile>
      </ul>
      {more.length > 0 && (
        <details className="ab-ver gl-more">
          <summary>More numbers</summary>
          <dl className="gl-dl">
            {more.map((row) => (
              <div key={row.label}>
                <dt>{row.tip ? <Tip tip={row.tip}>{row.label}</Tip> : row.label}</dt>
                <dd>
                  {row.line && <Spark values={row.line} className="gl-dl-line" />}
                  {row.value}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  );
}
