import type { ReactNode } from "react";
import { logoSrc } from "@owndex/core/landing-brands.ts";

type WallRow = { tk: string; state: "own" | "buy"; slug: string; bg: string; name: string; value: string | null };

const ROWS: WallRow[] = [
  { tk: "KO", state: "own", slug: "cocacola", bg: "#D9261C", name: "Coca-Cola", value: "$12.40" },
  { tk: "AAPL", state: "own", slug: "apple", bg: "#111", name: "Apple", value: "$8.10" },
  { tk: "MCD", state: "buy", slug: "mcdonalds", bg: "#E2A400", name: "McDonald's", value: null },
];

const ITEMS: ReadonlyArray<{ title: string; text: string; icon: ReactNode }> = [
  {
    title: "Bought and owned, side by side",
    text: "Every brand you scan lands on your wall. See which ones you only buy, and which ones you own a piece of.",
    icon: (
      <>
        <rect x="3" y="3" width="7" height="7" rx="1.5" />
        <rect x="14" y="3" width="7" height="7" rx="1.5" />
        <rect x="3" y="14" width="7" height="7" rx="1.5" />
        <rect x="14" y="14" width="7" height="7" rx="1.5" />
      </>
    ),
  },
  {
    title: "Small steps, one dollar at a time",
    text: "Add $1 here and there. Your wall shows how each piece is doing since the day you got it.",
    icon: (
      <>
        <path d="M3 17l6-6 4 4 8-8" />
        <path d="M14 7h7v7" />
      </>
    ),
  },
  {
    title: "Sell any time, in plain words",
    text: "Changed your mind? Sell your piece back for USDC in a tap. We tell you what you get before you confirm.",
    icon: (
      <>
        <path d="M12 3l8 4v5c0 5-3.5 8-8 9-4.5-1-8-4-8-9V7z" />
        <path d="M9 12l2 2 4-4" />
      </>
    ),
  },
];

/**
 * The brand wall section. Its three steps follow the scroll (see SiteMotion). The wall rows and the sell card show
 * a user's own amounts, so each one is labeled as an example.
 */
export function Wall() {
  return (
    <div className="wl-pin">
      <section className="wl">
        <div className="wl-l">
          <div className="wl-eye">[ Your brand wall ]</div>
          <h2>
            A wall of brands <em>you own.</em>
          </h2>
          <ul className="wl-list">
            {ITEMS.map((item, i) => (
              <li className={i === 0 ? "on" : undefined} data-i={i} key={item.title}>
                <span className="wl-ic">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    {item.icon}
                  </svg>
                </span>
                <div>
                  <b>{item.title}</b>
                  <p>{item.text}</p>
                </div>
              </li>
            ))}
          </ul>
          <a className="btn btn-black wl-btn" href="/app/wall">
            See my brands
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <path d="M7 17 17 7M8 7h9v9" />
            </svg>
          </a>
        </div>
        <div className="wl-r">
          <div className="wl-panel">
            <div className="wr">
              <div className="wr-eg">
                <span className="eg">Example</span>
              </div>
              {ROWS.map((row) => (
                <div className="wr-row" key={row.tk}>
                  <div className="wr-tags">
                    <span className="wr-tk">{row.tk}</span>
                    <span className={`wr-st ${row.state}`}>{row.state === "own" ? "Owned" : "Bought"}</span>
                  </div>
                  <div className="wr-main">
                    <span className="wr-lg" style={{ background: row.bg }}>
                      <img src={logoSrc(row.slug, "ffffff")} alt="" width={18} height={18} />
                    </span>
                    <b>{row.name}</b>
                    <span className={row.value ? "wr-v" : "wr-v muted"}>{row.value ?? "Own from $1"}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="wf">
            <div className="wf-k">Start from</div>
            <div className="wf-big">$1</div>
            <a className="wf-btn" href="/app/wall">
              See my wall
            </a>
          </div>
          <div className="ws">
            <div className="ws-k">
              Sell your piece <span className="eg">Example</span>
            </div>
            <div className="ws-row">
              <span>Coca-Cola</span>
              <b>0.179 KO</b>
            </div>
            <div className="ws-row">
              <span>You get</span>
              <b>$12.40 USDC</b>
            </div>
            <a className="ws-btn" href="/app/wall">
              Sell now
            </a>
          </div>
        </div>
      </section>
    </div>
  );
}
