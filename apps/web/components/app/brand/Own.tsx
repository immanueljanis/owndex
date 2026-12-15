"use client";

import { useState } from "react";
import type { BrandResponse } from "@owndex/core/brand.ts";
import type { IssuerCard, VersionMarket } from "@owndex/core/market.ts";
import { bestOf } from "../../../lib/brand-view.ts";
import { usd } from "../../../lib/format.ts";
import { holdingLine, issuerSize } from "../../../lib/market-view.ts";
import { BrandLogo } from "../BrandLogo.tsx";
import type { BestState, MarketState } from "./hooks.ts";
import { Tip } from "./Tip.tsx";

/**
 * The token versions for the amount of the order panel, behind a disclosure: Owndex already picks the best one, so the
 * table is only for people who want the detail.
 */
function Versions({ brand, best }: { brand: BrandResponse; best: BestState }) {
  const answer = bestOf(brand, best.best);
  const forAmount = best.best ? ` for ${usd(best.best.usd)}` : "";
  return (
    <details className="ab-ver">
      <summary>Compare versions{forAmount}</summary>
      {answer ? (
        <div className="ab-ver-body">
          {answer.rows.map((row) => (
            <div key={row.issuer} className={`ab-ver-row${row.best ? " best" : ""}`}>
              <span>
                {row.issuer}
                {row.best && <span className="ab-pick">Owndex picks this</span>}
              </span>
              <span className="mono">{row.shares}</span>
            </div>
          ))}
          {answer.detail && <p className="ab-fine">{answer.detail}</p>}
        </div>
      ) : (
        <p className="ab-fine">{best.loading ? "Checking the prices…" : (best.error ?? "Enter an amount to compare the versions.")}</p>
      )}
    </details>
  );
}

/** The logo of an issuer through `/api/news-image`, or its first letter when it has none or the image fails. */
function IssuerMark({ issuer }: { issuer: IssuerCard }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="ow-mark" aria-hidden="true">
      {issuer.logo && !failed ? (
        <img src={`/api/news-image?url=${encodeURIComponent(issuer.logo)}`} alt="" width={20} height={20} onError={() => setFailed(true)} />
      ) : (
        issuer.name.charAt(0).toUpperCase()
      )}
    </span>
  );
}

/** The issuer as a chip. Its size shows on hover, focus or tap when CoinGecko gives one. */
function Issuer({ version }: { version: VersionMarket }) {
  const card = version.issuer;
  if (!card) return <span className="ow-chip">Issued by {version.holding.issuer}</span>;
  const size = issuerSize(card);
  const content = (
    <>
      <IssuerMark issuer={card} />
      Issued by {card.name}
    </>
  );
  return size ? (
    <Tip tip={size} className="ow-chip">
      {content}
    </Tip>
  ) : (
    <span className="ow-chip">{content}</span>
  );
}

/** The words of the issuer about its token, with a link to its site, behind a disclosure. */
function HowItWorks({ version }: { version: VersionMarket }) {
  const { quote, website, issuer } = version.holding;
  if (!quote) return null;
  const host = website ? URL.parse(website)?.hostname.replace(/^www\./, "") : null;
  return (
    <details className="ab-ver">
      <summary>How it works</summary>
      <div className="ab-ver-body ow-how">
        <blockquote>“{quote}”</blockquote>
        <p className="ab-fine">
          {issuer}
          {website && host && (
            <>
              {" on "}
              <a href={website} target="_blank" rel="noopener noreferrer">
                {host}
              </a>
            </>
          )}
        </p>
      </div>
    </details>
  );
}

/**
 * What a person owns after a buy, for the version that Owndex buys for the amount: one token against one share in a small
 * picture ("=" for a 1:1 backing, "≈" otherwise), one line built from the issuer description, the issuer with its size,
 * the number of versions when Owndex has a choice between them, and two disclosures: the words of the issuer and the version table. Without market
 * data it keeps the version count and the table, and a stock with no Solana version and no market data shows no section.
 * Market data lists only the versions with a pool, while the brand count includes ones that do not trade. The count prefers
 * the versions that answered a quote for the amount, so it matches the comparison under it.
 */
export function Own({ brand, best, market, version }: { brand: BrandResponse; best: BestState; market: MarketState; version: VersionMarket | null }) {
  const count = brand.answers.versions.count;
  const quoted = best.best?.best ? 1 + best.best.others.length : null;
  const trading = quoted ?? (market.status === "ok" ? market.data.versions.length : count);
  const line = version ? holdingLine(version.holding, brand.name) : null;
  if (!line && count === 0 && market.status !== "loading") return null;
  return (
    <section className="bp-sec ow" aria-labelledby="ow-title">
      <div className="bp-sec-head">
        <h2 id="ow-title">What you own</h2>
      </div>
      <div className="ow-card">
        {line ? (
          <div className="ow-top">
            <p className="ow-eq" aria-hidden="true">
              <span className="ow-tok mono">1 {line.symbol}</span>
              <b>{line.sign}</b>
              <span className="ow-share">
                <BrandLogo brand={brand.name} symbol={brand.symbol} image={brand.image} size="sm" />1 {brand.name} share
              </span>
            </p>
            <p className="ow-line">{line.text}</p>
          </div>
        ) : (
          market.status === "loading" && (
            <div className="ow-top" role="status" aria-label="Loading what you own">
              <div className="skel ow-sk-eq" />
              <div className="skel ab-sk ab-sk-1" />
            </div>
          )
        )}
        {(version || (brand.tradable && trading > 1)) && (
          <div className="ow-row">
            {version && <Issuer version={version} />}
            {brand.tradable && trading > 1 && <span className="ow-count">Owndex picks the best of {trading} versions.</span>}
          </div>
        )}
        <div className="ow-more">
          {version && <HowItWorks version={version} />}
          {brand.tradable && trading > 1 && <Versions brand={brand} best={best} />}
        </div>
      </div>
    </section>
  );
}
