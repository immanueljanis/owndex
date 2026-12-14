"use client";

import { useEffect, useState } from "react";
import type { NewsAnswer } from "../../../lib/news.ts";
import { api } from "../../../lib/client/api.ts";
import { newsView, type NewsRow, type NewsView } from "../../../lib/client/news-view.ts";
import { CoinGeckoCredit } from "../../CoinGeckoCredit.tsx";
import "./news.css";

const OUT_ICON = (
  <svg className="nw-out" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7 17 17 7M9 7h8v8" />
  </svg>
);

/** One item. A linked title covers the whole row as its tap target and opens the source in a new tab. */
function Row({ row }: { row: NewsRow }) {
  return (
    <li className="nw-item">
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
      <p className="nw-meta">
        {row.web && <span className="nw-web">From the web</span>}
        <span>{row.source}</span>
        {row.date && <span className="nw-date">{row.date}</span>}
      </p>
    </li>
  );
}

function Body({ view, name, onRetry }: { view: NewsView | null; name: string; onRetry(): void }) {
  if (view === null) {
    return (
      <div role="status">
        <p className="nw-wait">Looking for recent news. This can take a few seconds.</p>
        <div className="skel nw-sk" />
        <div className="skel nw-sk" />
        <div className="skel nw-sk" />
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
  return (
    <>
      <ul className="nw-list">
        {view.rows.map((row, i) => (
          <Row key={`${i}-${row.title}`} row={row} />
        ))}
      </ul>
      {view.credit && (
        <p className="nw-credit">
          <CoinGeckoCredit link />
        </p>
      )}
    </>
  );
}

/**
 * Up to 3 recent news items about the brand from `/api/news/{id}`. It mounts with the loaded brand, so the news call starts
 * after the brand data and never holds up the order panel. It is the last card of the page, because an answer can take
 * 12 seconds and its height then changes: no other card moves. Every error stays inside this card.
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
    <section className="tr-card nw" aria-labelledby="nw-title" aria-busy={view === null}>
      <h2 id="nw-title">In the news</h2>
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
