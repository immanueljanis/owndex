"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import type { NewsAnswer } from "@owndex/core/news.ts";
import { api } from "../../../lib/api.ts";
import { newsView, type NewsRow, type NewsView } from "../../../lib/news-view.ts";
import { CoinGeckoCredit } from "../../CoinGeckoCredit.tsx";
import "./news.css";

const OUT_ICON = (
  <svg className="nw-out" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7 17 17 7M9 7h8v8" />
  </svg>
);

/**
 * The picture of a row: the CoinGecko image through `/api/news-image` when the item has one, else the CoinGecko symbol
 * for an insight or a news icon. An image that fails to load falls back to the icon.
 */
function Thumb({ row }: { row: NewsRow }) {
  const [failed, setFailed] = useState(false);
  if (row.image && !failed) {
    return (
      <span className="nw-pic">
        <img src={row.image} alt="" width={72} height={72} loading="lazy" decoding="async" onError={() => setFailed(true)} />
      </span>
    );
  }
  return (
    <span className={`nw-pic nw-mark${row.insight ? " cg" : ""}`} aria-hidden="true">
      {row.insight ? (
        <img src="/coingecko.svg" alt="" width={28} height={28} />
      ) : (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 5h13v14H6a2 2 0 0 1-2-2z" />
          <path d="M17 9h3v8a2 2 0 0 1-2 2h-1M8 9h5M8 13h5M8 16h3" />
        </svg>
      )}
    </span>
  );
}

/** One item. A linked title covers the whole row as its tap target and opens the source in a new tab. */
function Row({ row }: { row: NewsRow }) {
  return (
    <li className="nw-item">
      <Thumb row={row} />
      <div className="nw-body">
        <p className="nw-meta">
          <span>{row.source}</span>
          {row.date && (
            <time dateTime={row.date.iso} title={row.date.full}>
              {row.date.text}
              <span className="nw-vh"> ({row.date.full})</span>
            </time>
          )}
        </p>
        <h3 className="nw-title">
          {row.url ? (
            <a href={row.url} target="_blank" rel="noopener noreferrer">
              {row.title}
              {OUT_ICON}
              <span className="nw-vh"> (opens in a new tab)</span>
            </a>
          ) : (
            row.title
          )}
        </h3>
        {row.why && <p className="nw-why">{row.why}</p>}
      </div>
    </li>
  );
}

/** The laptop layout of the brand page starts at this width. */
const WIDE = "(min-width: 960px)";

function watchWide(change: () => void): () => void {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}

/** The number of news rows that show before a person asks for more: 2 on a laptop, 1 on a phone. */
function useFirstRows(): number {
  return useSyncExternalStore(watchWide, () => (window.matchMedia(WIDE).matches ? 2 : 1), () => 2);
}

function Body({ view, name, onRetry }: { view: NewsView | null; name: string; onRetry(): void }) {
  const [all, setAll] = useState(false);
  const first = useFirstRows();
  if (view === null) {
    return (
      <div role="status">
        <p className="nw-wait">Looking for recent news. This can take a few seconds.</p>
        {Array.from({ length: first }, (_, i) => (
          <div key={i} className="nw-sk">
            <div className="skel nw-sk-pic" />
            <div className="nw-sk-lines">
              <div className="skel" />
              <div className="skel" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (view.kind === "empty") return <p className="nw-msg">No news about {name} in the last 30 days.</p>;
  if (view.kind === "problem") {
    return (
      <div className="nw-msg" role="status">
        <p>{view.message}</p>
        {view.retry && (
          <button type="button" className="nw-retry" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    );
  }
  const more = view.rows.length - first;
  return (
    <>
      <ul className="nw-list" id="nw-list">
        {(all ? view.rows : view.rows.slice(0, first)).map((row, i) => (
          <Row key={`${i}-${row.title}`} row={row} />
        ))}
      </ul>
      {more > 0 && (
        <button type="button" className="bp-more nw-more" aria-expanded={all} aria-controls="nw-list" onClick={() => setAll(!all)}>
          {all ? "Show less" : `More news (${more})`}
        </button>
      )}
      {(view.credit || view.rows.some((row) => row.web)) && (
        <div className="nw-credit">
          {view.rows.some((row) => row.web) && <p>Summaries by Owndex.</p>}
          {view.credit && (
            <p>
              <CoinGeckoCredit link />
            </p>
          )}
        </div>
      )}
    </>
  );
}

/**
 * Up to 3 recent news items about the brand from `/api/news/{id}`, each with its date and an image or a source mark. The
 * first 2 show on a laptop and the first 1 on a phone, and a "More news" button shows the rest. It mounts with the loaded brand, so the news call starts after the
 * brand data and never holds up the order panel. An answer can take 12 seconds; the skeleton keeps the height of the first rows
 * meanwhile. Every error stays inside this section.
 */
export function News({ id, name }: { id: string; name: string }) {
  const [view, setView] = useState<NewsView | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    api<NewsAnswer>(`/api/news/${encodeURIComponent(id)}`).then((r) => {
      if (live) setView(newsView(r));
    });
    return () => {
      live = false;
    };
  }, [id, attempt]);
  return (
    <section className="bp-sec nw" aria-labelledby="nw-title" aria-busy={view === null}>
      <div className="bp-sec-head">
        <h2 id="nw-title">In the news</h2>
      </div>
      <Body
        view={view}
        name={name}
        onRetry={() => {
          setView(null);
          setAttempt((n) => n + 1);
        }}
      />
    </section>
  );
}
