"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { BrandResponse } from "../../../lib/brand.ts";
import type { ApiError } from "../../../lib/client/api.ts";
import { checkAmount } from "../../../lib/client/order-view.ts";
import { pct, usd } from "../../../lib/client/format.ts";
import { addScan } from "../../../lib/client/scans.ts";
import { useWallet } from "../../../lib/client/wallet.tsx";
import { BrandLogo } from "../BrandLogo.tsx";
import { Answers } from "./Answers.tsx";
import { AskBox } from "./AskBox.tsx";
import { News } from "./News.tsx";
import { OrderPanel } from "./OrderPanel.tsx";
import { PriceChart } from "./PriceChart.tsx";
import { useBest, useBrand, useHolding } from "./hooks.ts";

function Loading() {
  return (
    <div className="bp" role="status" aria-label="Loading the company">
      <div className="skel bp-sk-head" />
      <div className="skel bp-sk-order" />
      <div className="bp-answers">
        <div className="skel bp-sk-card" />
        <div className="skel bp-sk-card" />
        <div className="skel bp-sk-card" />
      </div>
      <div className="skel bp-sk-chart" />
    </div>
  );
}

function Problem({ error, retry }: { error: ApiError; retry(): void }) {
  const missing = error.code === "NOT_FOUND" || error.code === "INVALID_INPUT";
  return (
    <section className="bp-state fade">
      <h1>{missing ? "We could not find that company" : "This page did not load"}</h1>
      <p className="sub">{missing ? "Check the link, or find it again." : error.message}</p>
      {missing ? (
        <Link className="btn" href="/app">
          Find a brand
        </Link>
      ) : (
        <button type="button" className="btn" onClick={retry}>
          Try again
        </button>
      )}
    </section>
  );
}

function Loaded({ brand }: { brand: BrandResponse }) {
  const wallet = useWallet();
  const [text, setText] = useState("5");
  const best = useBest(brand.id, brand.tradable, checkAmount(text, brand.order).usd);
  const { holding, reload, updating } = useHolding(wallet.address, brand.id);
  useEffect(() => {
    addScan({ id: brand.id, symbol: brand.symbol, name: brand.name, brand: brand.name });
  }, [brand.id, brand.symbol, brand.name]);
  const day = brand.answers.change.day;
  return (
    <div className="bp fade">
      <header className="bp-head">
        <BrandLogo brand={brand.name} symbol={brand.symbol} image={brand.image} />
        <div className="bp-id">
          <span className="k">{brand.symbol}</span>
          <h1>{brand.name}</h1>
        </div>
        {brand.price.usd !== null && (
          <div className="bp-px">
            <b>{usd(brand.price.usd)}</b>
            {day !== null && <span className={`chg ${day >= 0 ? "up" : "dn"}`}>{pct(day)} today</span>}
          </div>
        )}
      </header>
      <OrderPanel brand={brand} text={text} onText={setText} best={best} holding={holding} updating={updating} onTraded={reload} />
      <Answers brand={brand} best={best} />
      <PriceChart brand={brand} />
      <News id={brand.id} name={brand.name} />
      <AskBox id={brand.id} name={brand.name} />
    </div>
  );
}

/**
 * The page of one brand: header, order panel, the 5 answers and the one-year line.
 * It loads the brand, shows a skeleton, a not-found message or a retry message, and saves the brand to the scan history once it loads.
 */
export function BrandView({ id }: { id: string }) {
  const { state, retry } = useBrand(id);
  if (state.status === "loading") return <Loading />;
  if (state.status === "error") return <Problem error={state.error} retry={retry} />;
  return <Loaded brand={state.brand} />;
}
