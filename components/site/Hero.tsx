import { Fragment, type CSSProperties } from "react";
import { amount, pct, usd } from "../../lib/client/format.ts";
import { easeWord, type BrandCard, type Live } from "../../lib/client/landing.ts";
import { logoSrc } from "./brands.ts";
import { Change } from "./Change.tsx";
import type { CssVars } from "./css.ts";
import { Spark } from "./Spark.tsx";

type Float = { slug: string; x: number; y: number; size: number; delay: number; seconds: number; card?: keyof Live };

const FLOATS: Float[] = [
  { slug: "apple", x: 9, y: 23, size: 66, delay: 0, seconds: 5.5, card: "aapl" },
  { slug: "netflix", x: 5, y: 50, size: 54, delay: 0.35, seconds: 6.4, card: "nflx" },
  { slug: "cocacola", x: 17, y: 72, size: 78, delay: 0.7, seconds: 7.3, card: "ko" },
  { slug: "spotify", x: 25, y: 13, size: 48, delay: 1.05, seconds: 8.2 },
  { slug: "nike", x: 8, y: 84, size: 50, delay: 1.4, seconds: 5.5 },
  { slug: "starbucks", x: 80, y: 21, size: 60, delay: 1.75, seconds: 6.4 },
  { slug: "tesla", x: 94, y: 40, size: 48, delay: 2.1, seconds: 7.3 },
  { slug: "mcdonalds", x: 88, y: 60, size: 70, delay: 2.45, seconds: 8.2, card: "mcd" },
  { slug: "google", x: 75, y: 85, size: 56, delay: 2.8, seconds: 5.5 },
  { slug: "nvidia", x: 95, y: 80, size: 44, delay: 3.15, seconds: 6.4 },
];

const HEADLINE = ["Own", "what", "you"];

const STEPS: ReadonlyArray<readonly [string, string, string]> = [
  ["01", "Point at any brand", "Open the camera and aim it at a can, a logo or an app on your screen."],
  ["02", "We scan it", "Owndex spots the brand and matches it to the company that owns it."],
  ["03", "Read the five answers", "Who owns it, how it's doing, and what a year looks like. In plain words, no jargon."],
  ["04", "Own a piece", "Pick an amount from $1 and pay with USDC. The brand lands on your wall."],
  ["05", "It's yours", "You get a plain receipt, and Coca-Cola now sits on your brand wall as a brand you own."],
];

const EXAMPLE_PAY = 5;

function money(n: number): string {
  return `$${n}`;
}

function wordDelay(i: number): CSSProperties {
  return { transitionDelay: `${(0.25 + 0.09 * i).toFixed(2)}s` };
}

function FloatCard({ card, id }: { card: BrandCard; id: string }) {
  const first = card.series[0];
  const last = card.series[card.series.length - 1];
  const up = (card.change1yPct ?? last - first) >= 0;
  return (
    <span className="fc">
      <span className="fc-top">
        <span className="fc-n">{card.name}</span>
        <span className="fc-t">{card.symbol}</span>
      </span>
      <span className="fc-p">
        <b>{usd(card.price)}</b>
        {card.change1yPct === null ? null : <span className={up ? "fc-c" : "fc-c dn"}>{pct(card.change1yPct, 1)}</span>}
      </span>
      <Spark values={card.series} width={178} height={42} color={up ? "#0B7A3E" : "#C0362C"} id={id} strokeWidth={1.8} />
      <span className="fc-f">
        <span>Past year</span>
        <span>Data by CoinGecko</span>
      </span>
    </span>
  );
}

function FloatBadge({ f, live }: { f: Float; live: Live }) {
  const card = f.card ? live[f.card] : null;
  const style: CssVars = { "--x": `${f.x}%`, "--y": `${f.y}%`, "--s": `${f.size}px`, "--d": `${f.delay.toFixed(2)}s`, "--t": `${f.seconds}s` };
  return (
    <span className={f.x > 50 ? "fl r" : "fl"} style={style}>
      <img src={logoSrc(f.slug)} alt="" width={f.size} height={f.size} />
      {card ? <FloatCard card={card} id={`fg-${f.slug}`} /> : null}
    </span>
  );
}

function Arrow() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

function ReceiptPane({ ko }: { ko: BrandCard | null }) {
  return (
    <div className="pane pane-r">
      <div className="rc-top">
        <span className="rc-av lg-av" style={{ background: "#E41E2B" }}>
          <img src={logoSrc("cocacola", "ffffff")} alt="" width={20} height={20} />
        </span>
        <div>
          <div className="rc-k">Made by</div>
          <div className="rc-co">The Coca-Cola Company</div>
        </div>
      </div>
      <div className="rc-line" />
      {ko ? (
        <>
          <div className="rc-row">
            <span>Share price</span>
            <b>{usd(ko.price)}</b>
          </div>
          {ko.change24hPct === null ? null : (
            <div className="rc-row">
              <span>Today</span>
              <Change value={ko.change24hPct} digits={2} />
            </div>
          )}
          {ko.change1yPct === null ? null : (
            <div className="rc-row">
              <span>Past year</span>
              <Change value={ko.change1yPct} />
            </div>
          )}
          <div className="rc-row">
            <span>Easy to sell</span>
            <b>{easeWord(ko.level)}</b>
          </div>
        </>
      ) : null}
      <div className="rc-line" />
      <div className="rc-foot">Data by CoinGecko</div>
    </div>
  );
}

function BuyPane({ own }: { own: string | null }) {
  return (
    <div className="pane pane-b">
      <span className="eg eg-corner">Example</span>
      <div className="rc-k" style={{ textAlign: "center" }}>
        You pay
      </div>
      <div className="by-amt">{money(EXAMPLE_PAY)}</div>
      <div className="by-chips">
        <span>$1</span>
        <span className="on">$5</span>
        <span>$10</span>
        <span>$20</span>
      </div>
      {own ? (
        <div className="rc-row">
          <span>You own</span>
          <b>{own}</b>
        </div>
      ) : null}
      <div className="rc-row">
        <span>Network fee</span>
        <b>$0, on us</b>
      </div>
      <div className="by-btn">{`Own Coca-Cola for ${money(EXAMPLE_PAY)}`}</div>
    </div>
  );
}

function DonePane({ ko, own }: { ko: BrandCard | null; own: string | null }) {
  return (
    <div className="pane pane-d">
      <span className="eg eg-corner">Example</span>
      <div className="dn-ok">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      </div>
      <div className="dn-t">You own a piece of Coca-Cola</div>
      <div className="dn-s">Receipt</div>
      <div className="rc-line" />
      <div className="rc-row">
        <span>You paid</span>
        <b>{usd(EXAMPLE_PAY)} USDC</b>
      </div>
      {own ? (
        <div className="rc-row">
          <span>You own</span>
          <b>{own}</b>
        </div>
      ) : null}
      {ko ? (
        <div className="rc-row">
          <span>Price</span>
          <b>{usd(ko.price)}</b>
        </div>
      ) : null}
      <div className="rc-row">
        <span>Network fee</span>
        <b>$0.00</b>
      </div>
      <div className="rc-line" />
      <div className="dn-wall">Added to your brand wall</div>
    </div>
  );
}

/**
 * The blue hero. The words and the actions sit on top, then the scroll story takes over:
 * the phone comes up, scans a Coca-Cola can, shows five answers and an example purchase.
 * The numbers on the floating cards and in the first sheet are live. The purchase sheets are labeled as examples.
 */
export function Hero({ live }: { live: Live }) {
  const own = live.ko ? `${amount(EXAMPLE_PAY / live.ko.price)} KO` : null;
  return (
    <div className="story hero-pin" id="story" data-s="0">
      <section className="sky">
        <div className="grid" aria-hidden="true" />
        <div className="wrap sky-body">
          <div className="sky-copy">
            <p className="pill" style={{ transitionDelay: "0.1s" }}>
              Own a piece of a brand from $1
            </p>
            <h1 className="h-hero">
              <span className="ln">
                {HEADLINE.map((word, i) => (
                  <Fragment key={word}>
                    <span className="w" style={wordDelay(i)}>
                      {word}
                    </span>{" "}
                  </Fragment>
                ))}
                <span className="w" style={wordDelay(HEADLINE.length)}>
                  <em>buy.</em>
                </span>
              </span>
            </h1>
            <p className="sky-sub" style={{ transitionDelay: "0.67s" }}>
              Point your camera at a can, a logo or an app. We find the company behind it and let you own a piece.
            </p>
            <div className="store" style={{ transitionDelay: "0.79s" }}>
              <a className="cta-main" href="/app">
                Launch app
                <Arrow />
              </a>
              <a className="cta-ghost" href="#story">
                See how it works
              </a>
            </div>
            <div className="store-note" style={{ transitionDelay: "0.91s" }}>
              No app to install. Start from $1.
            </div>
          </div>
        </div>
        <div className="floats" aria-hidden="true">
          {FLOATS.map((f) => (
            <FloatBadge key={f.slug} f={f} live={live} />
          ))}
        </div>
        <div className="sky-scroll" aria-hidden="true">
          <i />
          Scroll to see it work
        </div>
        <div className="st-pin st-stage">
          <div className="st-cap">
            <div className="st-steps">
              {STEPS.map(([n, title, text], k) => (
                <div className="st-step" data-k={k} key={n}>
                  <span className="st-n">{n}</span>
                  <h3>{title}</h3>
                  <p>{text}</p>
                </div>
              ))}
            </div>
          </div>
          <div className="st-phone">
            <img src="/phone-scan-3.webp" alt="Owndex camera pointed at a Coca-Cola can" width={953} height={1651} />
            <div className="st-hint">Point at a brand</div>
            <div className="scx st-scan" aria-hidden="true">
              <div className="scx-box">
                <i />
                <i />
                <i />
                <i />
                <span className="scx-line" />
              </div>
              <div className="scx-tag">
                Coca-Cola <b>Found</b>
              </div>
            </div>
            <div className="st-sheet">
              <div className="st-grab" />
              <ReceiptPane ko={live.ko} />
              <BuyPane own={own} />
              <DonePane ko={live.ko} own={own} />
            </div>
          </div>
          <div className="st-prog" aria-hidden="true">
            {STEPS.map(([n]) => (
              <i key={n} />
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
