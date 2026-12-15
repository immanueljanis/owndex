"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { BrandResponse } from "@owndex/core/brand.ts";
import type { ApiError } from "../../../lib/api.ts";
import { RAIL_TOP, railTop } from "../../../lib/brand-view.ts";
import { boughtVersion } from "../../../lib/market-view.ts";
import { checkAmount } from "../../../lib/order-view.ts";
import { addScan } from "../../../lib/scans.ts";
import { useWallet } from "../../../lib/wallet.tsx";
import { BrandLogo } from "../BrandLogo.tsx";
import { About } from "./About.tsx";
import { AskBox } from "./AskBox.tsx";
import { Glance } from "./Glance.tsx";
import { News } from "./News.tsx";
import { OrderPanel } from "./OrderPanel.tsx";
import { Own } from "./Own.tsx";
import { PriceChart } from "./PriceChart.tsx";
import { useBest, useBrand, useHolding, useMarket, useProfile, type ProfileState } from "./hooks.ts";

function Loading() {
  return (
    <div className="bp" role="status" aria-label="Loading the company">
      <div className="bp-hero">
        <div className="bp-hero-in">
          <div className="bp-sk-band bp-sk-name" />
          <div className="bp-sk-band bp-sk-price" />
        </div>
      </div>
      <div className="skel bp-chart bp-sk-chart" />
      <div className="bp-main">
        <div className="skel bp-sk-text" />
        <div className="skel bp-sk-text short" />
      </div>
      <div className="skel bp-sk-order" />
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

/** The name of the brand with its ticker and, once the profile loads, its sector. */
function Head({ brand, profile }: { brand: BrandResponse; profile: ProfileState }) {
  const sector = profile.status === "ok" ? profile.data.sector : null;
  return (
    <header className="bp-head">
      <BrandLogo brand={brand.name} symbol={brand.symbol} image={brand.image} />
      <div className="bp-id">
        <h1>{brand.name}</h1>
        <p className="bp-tag">
          <span className="mono">{brand.symbol}</span>
          {sector && <span>{sector}</span>}
        </p>
      </div>
    </header>
  );
}

/**
 * On a phone, the buy action stays one tap away until the page reaches the order panel: a bar above the tabs that scrolls
 * down to it. It hides once the panel is on screen or above it, so the two never stack and the bar never sends a person back
 * up. It shows only for a brand that a version can trade.
 * The order panel counts as reached once its top clears the dock and the bar (about 220px), and it stays reached after the page
 * passes it. The scroll listener uses capture, so it catches a scroll of any container, not only the window.
 */
function BuyBar({ brand }: { brand: BrandResponse }) {
  const [panelShown, setPanelShown] = useState(false);
  useEffect(() => {
    const panel = document.getElementById("own");
    if (!panel) return;
    const check = () => setPanelShown(panel.getBoundingClientRect().top < window.innerHeight - 220);
    check();
    document.addEventListener("scroll", check, { passive: true, capture: true });
    window.addEventListener("resize", check);
    return () => {
      document.removeEventListener("scroll", check, { capture: true });
      window.removeEventListener("resize", check);
    };
  }, []);
  if (!brand.tradable) return null;
  return (
    <div className={`bp-bar${panelShown ? " off" : ""}`} inert={panelShown}>
      <div className="bp-bar-in">
        <span className="bp-bar-px">
          <b>From ${brand.order.minUsd}</b>
          <span>We pay the network fee</span>
        </span>
        <a
          className="bp-bar-go"
          href="#own"
          onClick={(event) => {
            event.preventDefault();
            const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            document.getElementById("own")?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
          }}
        >
          Own a piece
        </a>
      </div>
    </div>
  );
}

/** The sticky `top` of the laptop rail, measured again when the rail or the viewport changes height. See `railTop`. */
function useRailTop(rail: RefObject<HTMLDivElement | null>): number {
  const [top, setTop] = useState(RAIL_TOP);
  useEffect(() => {
    const el = rail.current;
    if (!el) return;
    const fit = () => setTop(railTop(window.innerHeight, el.offsetHeight));
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    window.addEventListener("resize", fit);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [rail]);
  return top;
}

function Loaded({ brand }: { brand: BrandResponse }) {
  const wallet = useWallet();
  const [text, setText] = useState("5");
  const best = useBest(brand.id, brand.tradable, checkAmount(text, brand.order).usd);
  const profile = useProfile(brand.id);
  const market = useMarket(brand.id);
  const version = boughtVersion(market.status === "ok" ? market.data : null, best.best?.best?.mint ?? null);
  const { holding, reload, updating } = useHolding(wallet.address, brand.id);
  const rail = useRef<HTMLDivElement>(null);
  const top = useRailTop(rail);
  useEffect(() => {
    addScan({ id: brand.id, symbol: brand.symbol, name: brand.name, brand: brand.name });
  }, [brand.id, brand.symbol, brand.name]);
  return (
    <div className="bp fade">
      <PriceChart brand={brand} market={market}>
        <Head brand={brand} profile={profile} />
      </PriceChart>
      <div className="bp-main">
        <Glance brand={brand} market={market} version={version} />
        <Own brand={brand} best={best} market={market} version={version} />
        <About brand={brand} profile={profile} />
        <News id={brand.id} name={brand.name} />
      </div>
      <div className="bp-rail" ref={rail} style={{ top }}>
        <AskBox id={brand.id} name={brand.name} />
        <BuyBar brand={brand} />
        <div className="bp-side" id="own">
          <OrderPanel brand={brand} text={text} onText={setText} best={best} holding={holding} updating={updating} onTraded={reload} />
        </div>
      </div>
    </div>
  );
}

/**
 * The page of one brand, read as market intelligence: the name and the price on the sky band, the one-year line with its
 * range and changes in the first card over the lower edge of the band, then the brand at a glance in four small figures,
 * what a person owns after a buy, what the company is, then the news and the question box, so a person buys with understanding. On a laptop the order panel and the question box share the
 * right rail, which starts over the band and sticks as one unit. On a phone the main column and the rail have no boxes of
 * their own, so CSS order puts the order panel right after what you own and the question box last.
 * It loads the brand, shows a skeleton, a not-found message or a retry message, and saves the brand to the scan history once it loads.
 */
export function BrandView({ id }: { id: string }) {
  const { state, retry } = useBrand(id);
  if (state.status === "loading") return <Loading />;
  if (state.status === "error") return <Problem error={state.error} retry={retry} />;
  return <Loaded brand={state.brand} />;
}
