import { amount, pct, usd } from "../../lib/format.ts";
import { CoinGeckoCredit } from "../CoinGeckoCredit.tsx";
import type { Live } from "@owndex/core/landing-view.ts";
import { BRAND, brandHref, logoSrc, markSrc } from "@owndex/core/landing-brands.ts";
import type { CssVars } from "./css.ts";
import { Spark } from "./Spark.tsx";

/**
 * The logo row. `word` marks a brand whose official logo is its wordmark: the row draws the wordmark alone, `word` px wide and
 * about 16 px tall, instead of a 26 px square where a wordmark shrinks to a line. Each width comes from the height of the
 * wordmark inside its 24-unit Simple Icons box (for example Samsung's is 3.7 units, so it gets more width than Coca-Cola's 7.5).
 */
const MARQUEE: ReadonlyArray<{ slug: string; name: string; word?: number }> = [
  { slug: "cocacola", name: "Coca-Cola", word: 60 },
  { slug: "apple", name: "Apple" },
  { slug: "mcdonalds", name: "McDonald's" },
  { slug: "nike", name: "Nike" },
  { slug: "netflix", name: "Netflix" },
  { slug: "starbucks", name: "Starbucks" },
  { slug: "spotify", name: "Spotify" },
  { slug: "samsung", name: "Samsung", word: 78 },
  { slug: "tesla", name: "Tesla" },
  { slug: "google", name: "Google" },
  { slug: "meta", name: "Meta" },
  { slug: "nvidia", name: "Nvidia" },
  { slug: "adidas", name: "Adidas" },
  { slug: "toyota", name: "Toyota" },
  { slug: "sony", name: "Sony", word: 66 },
  { slug: "visa", name: "Visa", word: 48 },
  { slug: "mastercard", name: "Mastercard" },
  { slug: "paypal", name: "PayPal" },
  { slug: "airbnb", name: "Airbnb" },
  { slug: "uber", name: "Uber", word: 48 },
  { slug: "shopify", name: "Shopify" },
];

const EXAMPLE_PAY = 5;

function MarqueeTrack({ hidden }: { hidden?: boolean }) {
  return (
    <div className="mq-track" aria-hidden={hidden || undefined}>
      {MARQUEE.map(({ slug, name, word }) => (
        <span className={word ? "lg lg-word" : "lg"} key={slug}>
          <img src={markSrc(slug)} alt="" width={word ?? 26} height={26} style={word ? { width: word } : undefined} />
          <span className={word ? "vh" : undefined}>{name}</span>
        </span>
      ))}
    </div>
  );
}

function ScanCard() {
  return (
    <article className="ft">
      <div className="ft-art" style={{ "--t": "#EAF1FF" } as CssVars}>
        <div className="mc mc-a">
          <div className="mc-row">
            <span className="mc-k">Scanned</span>
            <span className="mc-pill">Matched</span>
          </div>
          <div className="mc-big">Coca-Cola</div>
          <div className="mc-sep" />
          <div className="mc-k">Made by</div>
          <div className="mc-row">
            <span className="mc-co">
              <i className="mc-av lg-av" style={{ background: "#E41E2B" }}>
                <img src={logoSrc("cocacola", "ffffff")} alt="" width={18} height={18} />
              </i>
              The Coca-Cola Company
            </span>
          </div>
        </div>
        <div className="mc mc-chip">Found it</div>
      </div>
      <h3>Point. Find. Done.</h3>
      <p>Show us a can, a logo or an app. We find the company that owns it.</p>
      <a className="ft-link" href="/app">
        Try a scan
      </a>
    </article>
  );
}

function AnswersCard({ ko }: { ko: Live["ko"] }) {
  const up = (ko?.change1yPct ?? 0) >= 0;
  return (
    <article className="ft" id="answers" style={{ scrollMarginTop: 96 }}>
      <div className="ft-art" style={{ "--t": "#E8F6EE" } as CssVars}>
        <div className="mc mc-b">
          <div className="mc-row">
            <span className="mc-k">How is it doing?</span>
            {ko && ko.change1yPct !== null ? <span className={up ? "mc-pill g" : "mc-pill r"}>{pct(ko.change1yPct, 1)}</span> : null}
          </div>
          {ko ? <div className="mc-big">{usd(ko.price)}</div> : null}
          {ko ? <Spark className="mc-chart" values={ko.series} width={220} height={60} color={up ? "#12A150" : "#B42318"} id="iag" strokeWidth={2.4} /> : null}
          <div className="mc-row mc-foot">
            <span>1 year ago</span>
            <span>Today</span>
          </div>
          {ko ? <div className="mc-foot">
              <CoinGeckoCredit />
            </div> : null}
        </div>
        {ko?.level === "easy" ? <div className="mc mc-chip">Easy to sell</div> : null}
      </div>
      <h3>Five answers, no jargon.</h3>
      <p>How it&apos;s doing, what a year ago looks like, and if it&apos;s easy to sell. In plain words.</p>
      <a className="ft-link" href={brandHref(BRAND.ko)}>
        See the 5 answers
      </a>
    </article>
  );
}

function OwnCard({ ko }: { ko: Live["ko"] }) {
  const own = ko ? `${amount(EXAMPLE_PAY / ko.price)} KO` : "a piece of KO";
  return (
    <article className="ft">
      <div className="ft-art" style={{ "--t": "#EEF1F8" } as CssVars}>
        <div className="mc mc-c">
          <div className="mc-row">
            <span className="mc-k">You pay</span>
            <span className="eg">Example</span>
          </div>
          <div className="mc-big">{usd(EXAMPLE_PAY)}</div>
          <div className="mc-sep" />
          <div className="mc-k">You own</div>
          <div className="mc-row">
            <span className="mc-mid">{own}</span>
            <span className="mc-pill">USDC</span>
          </div>
          <div className="mc-btn">Own from $1</div>
        </div>
        <div className="mc mc-chip">No network fee</div>
      </div>
      <h3>Own it from $1.</h3>
      <p>Pay with USDC and own a piece of the stock. We cover the network fee.</p>
      <a className="ft-link" href="/app">
        Start with $1
      </a>
    </article>
  );
}

/** The logo strip, the "how it works" heading and the three feature cards. It is the first block inside `.ia`. */
export function Features({ live }: { live: Live }) {
  return (
    <div className="wrap">
      <section className="ia-logos" aria-label="Some of the brands you can scan">
        <div className="mq">
          <MarqueeTrack />
          <MarqueeTrack hidden />
        </div>
      </section>

      <section id="how" className="ia-head" style={{ scrollMarginTop: 96 }}>
        <div className="wl-eye">[ How it works ]</div>
        <h2>
          You already pay for it.
          <br />
          Now <em className="hl">own a piece of it.</em>
        </h2>
        <p>
          From the can in your hand to the company behind it.
          <br />
          One place to find it, check it and own it.
        </p>
      </section>

      <section className="ia-feats">
        <ScanCard />
        <AnswersCard ko={live.ko} />
        <OwnCard ko={live.ko} />
      </section>
    </div>
  );
}
