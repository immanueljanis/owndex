import type { ReactNode } from "react";
import type { BrandResponse } from "../../../lib/brand.ts";
import { bestOf, changesOf, easyOf, ifBoughtOf, peopleOf } from "../../../lib/client/brand-view.ts";
import { usd } from "../../../lib/client/format.ts";
import type { BestState } from "./hooks.ts";

function Card({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section className="card ans" aria-labelledby={`bp-q${n}`}>
      <h2 className="q" id={`bp-q${n}`}>
        <b aria-hidden="true">{n}</b>
        <span>{title}</span>
      </h2>
      {children}
    </section>
  );
}

function BestCard({ brand, best }: { brand: BrandResponse; best: BestState }) {
  const answer = bestOf(brand, best.best);
  if (answer) {
    return (
      <>
        <p className="a">
          <strong>{answer.headline}</strong>
        </p>
        {answer.rows.map((row) => (
          <div key={row.issuer} className={`ver${row.best ? " best" : ""}`}>
            <span>
              {row.issuer}
              {row.best && <span className="bt">Best</span>}
            </span>
            <span className="mono">{row.shares}</span>
          </div>
        ))}
        {answer.detail && <p className="a bp-fine">{answer.detail}</p>}
      </>
    );
  }
  if (best.loading) return <div className="skel bp-line" role="status" aria-label="Checking prices" />;
  if (best.best === null) return <p className="a">{best.error ?? "Enter an amount to see the best version."}</p>;
  return <p className="a">No version has a price for this amount right now.</p>;
}

/**
 * The 5 answers of a brand in plain words. A card with no data is left out and the numbers stay in order.
 * Answer 3 follows the amount of the order panel through `best`, and it is hidden when no version trades.
 */
export function Answers({ brand, best }: { brand: BrandResponse; best: BestState }) {
  const changes = changesOf(brand.answers.change);
  const past = ifBoughtOf(brand.answers.ifBought);
  const easy = easyOf(brand.answers.easy);
  const people = peopleOf(brand.name, brand.answers.people);
  const cards: Array<[string, ReactNode]> = [
    [
      "How is it doing?",
      <>
        {brand.price.usd !== null ? (
          <p className="a">
            <strong className="bp-now">{usd(brand.price.usd)}</strong> right now
          </p>
        ) : (
          <p className="a">The price is not available right now.</p>
        )}
        {changes.length > 0 && (
          <div className="chips3">
            {changes.map((c) => (
              <span key={c.label} className={`chg ${c.up ? "up" : "dn"}`}>
                {c.label} {c.text}
              </span>
            ))}
          </div>
        )}
      </>,
    ],
  ];
  if (past) {
    cards.push([
      "What if you had bought earlier?",
      <>
        <div className="k">{past.when}</div>
        <p className="a">
          <strong>{past.text}</strong>
        </p>
        <p className="a bp-fine">Past results do not tell you what comes next.</p>
      </>,
    ]);
  }
  if (brand.tradable) cards.push(["Which version is best for your amount?", <BestCard key="best" brand={brand} best={best} />]);
  cards.push([
    "Easy to buy and sell?",
    <>
      <div className={`meter l${easy.level}`} aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <p className="a">
        <strong>{easy.title}.</strong> {easy.detail}
      </p>
    </>,
  ]);
  cards.push([
    "What are other people doing?",
    <>
      {people.holders && (
        <div className="row bp-row">
          <span>{people.holders.text}</span>
          {people.holders.trend && <b className={`mono ${people.holders.trend.tone === "flat" ? "" : people.holders.trend.tone}`}>{people.holders.trend.text}</b>}
        </div>
      )}
      {people.traders && <p className="a">{people.traders}</p>}
      {!people.holders && !people.traders && <p className="a">There is nothing to show about other people yet.</p>}
    </>,
  ]);
  return (
    <div className="bp-answers">
      {cards.map(([title, body], i) => (
        <Card key={title} n={i + 1} title={title}>
          {body}
        </Card>
      ))}
    </div>
  );
}
