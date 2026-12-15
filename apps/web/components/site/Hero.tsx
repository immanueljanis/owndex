import { Fragment, type CSSProperties } from "react";
import { amount, usd } from "../../lib/format.ts";
import { easeWord, type BrandCard, type Live } from "@owndex/core/landing-view.ts";
import { CoinGeckoCredit } from "../CoinGeckoCredit.tsx";
import { logoSrc } from "@owndex/core/landing-brands.ts";
import { Bubbles } from "./Bubbles.tsx";
import { Change } from "./Change.tsx";

const HEADLINE = ["Own", "the", "Brands"];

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
      <div className="rc-foot">
        <CoinGeckoCredit />
      </div>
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
              </span>
              <span className="ln">
                <span className="w" style={wordDelay(HEADLINE.length)}>
                  You
                </span>{" "}
                <span className="w" style={wordDelay(HEADLINE.length + 1)}>
                  <em>{"Already\u00A0Buy"}</em>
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
          </div>
        </div>
        <Bubbles live={live} />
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
            <div className="st-stat" aria-hidden="true">
              <i />
              Scanning
            </div>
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
          <div className="st-prog" role="group" aria-label="Story steps">
            {STEPS.map(([n, title], k) => (
              <button type="button" key={n} aria-label={`Step ${k + 1}: ${title}`}>
                <i />
              </button>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
