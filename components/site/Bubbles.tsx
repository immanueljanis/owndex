"use client";

import { useEffect, useState } from "react";
import { pct, usd } from "../../lib/client/format.ts";
import type { BrandCard, Live } from "../../lib/client/landing.ts";
import { BRAND, brandHref, logoSrc, type BrandKey } from "./brands.ts";
import type { CssVars } from "./css.ts";
import { Spark } from "./Spark.tsx";

type Float = { slug: string; key: BrandKey; short: string; x: number; y: number; size: number; delay: number; seconds: number; m?: number };

const FLOATS: Float[] = [
  { slug: "apple", key: "aapl", short: "Apple", x: 9, y: 23, size: 66, delay: 0, seconds: 5.5, m: 14 },
  { slug: "netflix", key: "nflx", short: "Netflix", x: 5, y: 50, size: 54, delay: 0.35, seconds: 6.4 },
  { slug: "cocacola", key: "ko", short: "Coca-Cola", x: 17, y: 72, size: 78, delay: 0.7, seconds: 7.3, m: 38 },
  { slug: "spotify", key: "spot", short: "Spotify", x: 25, y: 13, size: 48, delay: 1.05, seconds: 8.2 },
  { slug: "nike", key: "nke", short: "Nike", x: 8, y: 84, size: 50, delay: 1.4, seconds: 5.5 },
  { slug: "starbucks", key: "sbux", short: "Starbucks", x: 80, y: 21, size: 60, delay: 1.75, seconds: 6.4, m: 86 },
  { slug: "tesla", key: "tsla", short: "Tesla", x: 94, y: 40, size: 48, delay: 2.1, seconds: 7.3 },
  { slug: "mcdonalds", key: "mcd", short: "McDonald's", x: 88, y: 60, size: 70, delay: 2.45, seconds: 8.2, m: 62 },
  { slug: "google", key: "googl", short: "Google", x: 75, y: 85, size: 56, delay: 2.8, seconds: 5.5 },
  { slug: "nvidia", key: "nvda", short: "NVIDIA", x: 95, y: 80, size: 44, delay: 3.15, seconds: 6.4 },
];

/**
 * The side and the edge a card opens toward, so a card near the top or the bottom of the hero stays inside it.
 * A bubble with a mobile place `m` also shows on a narrow screen, in one row, and its card opens below it toward the middle.
 */
function place(f: Float, open: boolean): string {
  const m = f.m ?? -1;
  return ["fl", f.x > 50 && "r", f.y < 25 && "t", f.y > 75 && "b", m >= 0 && "m", m > 50 && "mr", open && "open"].filter(Boolean).join(" ");
}

/**
 * The card of one bubble. A brand with a pool on Solana gets a link to its page to own it from $1.
 * A brand with no pool says it is not for sale yet. A brand with no numbers says so and shows no CoinGecko credit.
 * Every card links to the five answers of the brand.
 */
function Card({ f, card, id }: { f: Float; card: BrandCard | null; id: string }) {
  const href = brandHref(BRAND[f.key]);
  if (!card) {
    return (
      <div className="fc" id={id}>
        <span className="fc-n">{f.short}</span>
        <p className="fc-msg">Prices are not loading right now.</p>
        <a className="fc-alt" href={href}>
          Read its five answers
        </a>
      </div>
    );
  }
  const first = card.series[0];
  const last = card.series[card.series.length - 1];
  const up = (card.change1yPct ?? last - first) >= 0;
  return (
    <div className="fc" id={id}>
      <span className="fc-top">
        <span className="fc-n">{card.name}</span>
        <span className="fc-t">{card.symbol}</span>
      </span>
      <span className="fc-p">
        <b>{usd(card.price)}</b>
        {card.change1yPct === null ? null : <span className={up ? "fc-c" : "fc-c dn"}>{pct(card.change1yPct, 1)}</span>}
      </span>
      <Spark values={card.series} width={200} height={42} color={up ? "#0B7A3E" : "#C0362C"} id={`fg-${f.slug}`} strokeWidth={1.8} />
      <span className="fc-f">
        <span>Past year</span>
        <span>Data by CoinGecko</span>
      </span>
      {card.level === "none" ? (
        <>
          <p className="fc-msg">Not for sale on Owndex yet.</p>
          <a className="fc-alt" href={href}>
            Read its five answers
          </a>
        </>
      ) : (
        <a className="fc-own" href={href}>{`Own ${f.short} from $1`}</a>
      )}
    </div>
  );
}

/**
 * The floating brand bubbles of the hero. A mouse shows a card on hover. A click, a tap, Enter or Space opens it and keeps it open.
 * A second click or a tap outside the bubbles closes it. Only one card stays open at a time.
 * Escape closes the open card and also hides a hover card until the pointer leaves that bubble, and focus inside a card goes back to its bubble.
 */
export function Bubbles({ live }: { live: Live }) {
  const [open, setOpen] = useState<string | null>(null);
  const [hush, setHush] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setHush(true);
      setOpen(null);
      document.activeElement?.closest(".fl")?.querySelector<HTMLElement>(".fl-b")?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!(event.target instanceof Element && event.target.closest(".fl"))) setOpen(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  return (
    <div className="floats" data-hush={hush || undefined}>
      {FLOATS.map((f) => {
        const isOpen = open === f.slug;
        const style: CssVars = { "--x": `${f.x}%`, "--y": `${f.y}%`, "--mx": `${f.m ?? f.x}%`, "--s": `${f.size}px`, "--d": `${f.delay.toFixed(2)}s`, "--t": `${f.seconds}s` };
        return (
          <div key={f.slug} className={place(f, isOpen)} style={style} onPointerLeave={() => setHush(false)}>
            <button
              type="button"
              className="fl-b"
              id={`fb-${f.slug}`}
              aria-label={`${f.short} price`}
              aria-expanded={isOpen}
              aria-controls={`fc-${f.slug}`}
              onClick={() => {
                setHush(false);
                setOpen(isOpen ? null : f.slug);
              }}
            >
              <img src={logoSrc(f.slug)} alt="" width={f.size} height={f.size} />
            </button>
            <Card f={f} card={live[f.key]} id={`fc-${f.slug}`} />
          </div>
        );
      })}
    </div>
  );
}
