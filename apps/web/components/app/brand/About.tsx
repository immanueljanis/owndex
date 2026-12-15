"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { BrandResponse } from "@owndex/core/brand.ts";
import { bestOf, factsOf, type Fact } from "../../../lib/brand-view.ts";
import { usd } from "../../../lib/format.ts";
import type { BestState, ProfileState } from "./hooks.ts";

/**
 * What the company does, cut to 3 lines. A "Read more" button shows only when the text is longer than that, and opens the
 * rest in place. Screen readers get the whole text in both states.
 */
function Lead({ text }: { text: string }) {
  const lead = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = lead.current;
    if (!el || open) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    measure();
    return () => watch.disconnect();
  }, [open, text]);
  return (
    <>
      <p id="ab-lead" ref={lead} className={open ? "ab-lead" : "ab-lead clamp"}>
        {text}
      </p>
      {long && (
        <button type="button" className="bp-more" aria-expanded={open} aria-controls="ab-lead" onClick={() => setOpen(!open)}>
          {open ? "Show less" : "Read more"}
        </button>
      )}
    </>
  );
}

/**
 * The profile of the company from `/api/profile/{id}`: a skeleton while it loads, and nothing when it fails. The sector
 * shows in the page head, so it is not repeated here. The "Known for" names sit on one line, which scrolls sideways on a phone.
 */
function Profile({ state }: { state: ProfileState }) {
  if (state.status === "none") return null;
  if (state.status === "loading") {
    return (
      <div className="ab-profile" role="status" aria-label="Loading the company profile">
        <div className="skel ab-sk ab-sk-1" />
        <div className="skel ab-sk ab-sk-2" />
        <div className="skel ab-sk ab-sk-3" />
      </div>
    );
  }
  const { whatItDoes, knownFor, howItMakesMoney } = state.profile;
  return (
    <div className="ab-profile">
      <Lead text={whatItDoes} />
      {knownFor.length > 0 && (
        <div className="ab-known">
          <h3 className="ab-k">Known for</h3>
          <ul className="ab-tags">
            {knownFor.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </div>
      )}
      {howItMakesMoney && (
        <dl className="ab-dl">
          <div>
            <dt>How it makes money</dt>
            <dd>{howItMakesMoney}</dd>
          </div>
        </dl>
      )}
      <p className="ab-ai">Summary made with AI. Not investment advice.</p>
    </div>
  );
}

/**
 * The token versions for the amount of the order panel, behind a disclosure: Owndex already picks the best one, so the
 * table is only for people who want the detail.
 */
function Versions({ brand, best }: { brand: BrandResponse; best: BestState }) {
  const answer = bestOf(brand, best.best);
  const forAmount = best.best ? ` for ${usd(best.best.usd)}` : "";
  return (
    <details className="ab-ver">
      <summary>Compare the versions{forAmount}</summary>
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

function Sentence({ fact }: { fact: Fact }) {
  return <p className="ab-say">{fact.parts.map((part, i) => (i % 2 === 1 ? <strong key={i}>{part}</strong> : part))}</p>;
}

/**
 * The intelligence part of the brand page: the company profile, then plain sentences from the brand data (what $10 put in a
 * year ago is worth, the holders, the bets of traders, how easy it is to buy and sell, and the token versions). The best
 * version for the amount sits behind a small disclosure, because the order panel already picks it.
 */
export function About({ brand, best, profile }: { brand: BrandResponse; best: BestState; profile: ProfileState }) {
  const facts = factsOf(brand.answers);
  return (
    <section className="bp-sec ab" aria-labelledby="ab-title">
      <div className="bp-sec-head">
        <h2 id="ab-title">About {brand.name}</h2>
      </div>
      <Profile state={profile} />
      <ul className="ab-facts" aria-label={`${brand.name} in numbers`}>
        {facts.map((fact) => (
          <li key={fact.id} className={`ab-fact f-${fact.id}`}>
            <Sentence fact={fact} />
            {fact.meter !== undefined && (
              <div className={`meter ab-meter l${fact.meter}`} aria-hidden="true">
                <i />
                <i />
                <i />
              </div>
            )}
            {fact.id === "ifBought" && <p className="ab-fine">Past results do not tell you what comes next.</p>}
            {fact.id === "versions" && brand.tradable && brand.answers.versions.count > 1 && <Versions brand={brand} best={best} />}
          </li>
        ))}
      </ul>
    </section>
  );
}
