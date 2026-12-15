import type { ReactNode } from "react";
import { changesOf, ifBoughtOf, peopleOf } from "../../lib/brand-view.ts";
import { pct, usd } from "../../lib/format.ts";
import { sparkPath, type BrandCard } from "@owndex/core/landing-view.ts";
import { BRAND, brandHref, logoSrc } from "@owndex/core/landing-brands.ts";
import { CoinGeckoCredit } from "../CoinGeckoCredit.tsx";
import type { CssVars } from "./css.ts";
import { LandingAsk } from "./LandingAsk.tsx";
import { LandingNews } from "./LandingNews.tsx";

const LINE_W = 640;
const LINE_H = 190;

/** The 1-year line of the brand, with the price a year ago under its start and today's price under its end. */
function YearLine({ ko }: { ko: BrandCard }) {
  const path = sparkPath(ko.series, LINE_W, LINE_H, 8);
  if (!path) return null;
  const up = ko.series[ko.series.length - 1] >= ko.series[0];
  const color = up ? "#0B7A3E" : "#B42318";
  const end: CssVars = { "--ex": `${(path.end.x / LINE_W) * 100}%`, "--ey": `${(path.end.y / LINE_H) * 100}%`, "--c": color };
  return (
    <figure className="un-line" style={end}>
      <div className="un-plot">
        <svg viewBox={`0 0 ${LINE_W} ${LINE_H}`} preserveAspectRatio="none" role="img" aria-label={`The ${ko.name} price over the past year, from ${usd(ko.series[0])} to ${usd(ko.price)}`}>
          <defs>
            <linearGradient id="un-area" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity=".16" />
              <stop offset="1" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={path.area} fill="url(#un-area)" />
          <path d={path.line} fill="none" stroke={color} strokeWidth={2.4} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="un-dot" aria-hidden="true" />
      </div>
      <figcaption>
        <span>
          1 year ago <b>{usd(ko.series[0])}</b>
        </span>
        <span>
          Today <b>{usd(ko.price)}</b>
        </span>
      </figcaption>
    </figure>
  );
}

function Row({ q, children }: { q: string; children: ReactNode }) {
  return (
    <div className="un-row">
      <dt>{q}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/**
 * The plain answers of the brand page, worded by the same functions from the same figures. A card from an older API
 * has no `answers`, so it keeps the day and year changes from the card itself and leaves out the other two answers.
 */
function PlainAnswers({ ko }: { ko: BrandCard }) {
  const change = ko.answers?.change ?? { day: ko.change24hPct, week: null, year: ko.change1yPct === null ? null : { pct: ko.change1yPct, sinceTs: null } };
  const past = ko.answers ? ifBoughtOf(ko.answers.ifBought) : null;
  const people = ko.answers ? peopleOf(ko.name, ko.answers.people) : null;
  return (
    <dl className="un-ans">
      <Row q="How is it doing?">
        <p className="un-a">
          <strong>{usd(ko.price)}</strong> right now.
        </p>
        <span className="un-chg">
          {changesOf(change).map((c) => (
            <span key={c.label} className={c.up ? "up" : "dn"}>
              {c.label} <b>{c.text}</b>
            </span>
          ))}
        </span>
      </Row>
      {past ? (
        <Row q="What if you had bought earlier?">
          <p className="un-a">
            {past.when}, <strong>{past.text}</strong>
          </p>
          <p className="un-fine">Past results do not tell you what comes next.</p>
        </Row>
      ) : null}
      {people && (people.holders || people.traders) ? (
        <Row q="What are other people doing?">
          {people.holders ? (
            <p className="un-a">
              <strong>{people.holders.text}</strong> on Solana
              {people.holders.trend ? <span className={`un-trend ${people.holders.trend.tone}`}>{people.holders.trend.text}</span> : null}
            </p>
          ) : null}
          {people.traders ? <p className="un-fine">{people.traders}</p> : null}
        </Row>
      ) : null}
    </dl>
  );
}

/**
 * "Understand it first": what sets Owndex apart, shown with the real brand page of Coca-Cola. The 1-year line and the plain
 * answers come from the live landing card. The news box reads the cached news once on load. The question box makes no
 * model call until the user asks. The not-investment-advice line sits under the answers and under the question box.
 */
export function Understand({ ko }: { ko: BrandCard | null }) {
  const name = "Coca-Cola";
  return (
    <section className="un" id="understand" aria-labelledby="un-title">
      <div className="un-head">
        <div>
          <div className="wl-eye">[ Understand it first ]</div>
          <h2 id="un-title">
            Know the company <em>before you own a piece.</em>
          </h2>
        </div>
        <p>Owndex reads the numbers and the news for you and says what they mean in plain words. Ask it anything about the company. Then you decide, with no countdown and no hype.</p>
      </div>
      <div className="un-sheet">
        <div className="un-co">
          <header className="un-id">
            <span className="un-logo lg-av" aria-hidden="true">
              <img src={logoSrc("cocacola", "ffffff")} alt="" width={30} height={30} />
            </span>
            <div>
              <h3>{name}</h3>
              <p>The Coca-Cola Company, KO</p>
            </div>
            {ko ? (
              <div className="un-price">
                <b>{usd(ko.price)}</b>
                {ko.change1yPct === null ? null : (
                  <span>
                    <b className={ko.change1yPct >= 0 ? "up" : "dn"}>{pct(ko.change1yPct, 1)}</b> in a year
                  </span>
                )}
              </div>
            ) : null}
          </header>
          {ko ? (
            <>
              <YearLine ko={ko} />
              <PlainAnswers ko={ko} />
            </>
          ) : (
            <p className="un-note">Prices are not loading right now. The answers come back when they do.</p>
          )}
        </div>
        <div className="un-side">
          <LandingAsk id={BRAND.ko} name={name} />
          <LandingNews id={BRAND.ko} name={name} />
        </div>
        <footer className="un-foot">
          <CoinGeckoCredit link />
          <span>Plain answers explain the data only. They are not investment advice.</span>
          <a href={brandHref(BRAND.ko)}>Open the {name} page</a>
        </footer>
      </div>
    </section>
  );
}
