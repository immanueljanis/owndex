"use client";

import { useEffect, useState } from "react";
import type { NewsAnswer } from "@owndex/core/news.ts";
import { api } from "../../lib/api.ts";
import { topNews } from "../../lib/landing-news.ts";
import { newsView, type NewsView } from "../../lib/news-view.ts";

const SHOWN = 2;

function Body({ view, name }: { view: NewsView | null; name: string }) {
  if (view === null) {
    return (
      <div className="un-news-wait" role="status" aria-label="Looking for recent news">
        <i />
        <i />
      </div>
    );
  }
  if (view.kind === "empty") return <p className="un-note">No news about {name} in the last 30 days.</p>;
  if (view.kind === "problem") return <p className="un-note">{view.message}</p>;
  return (
    <ul className="un-news">
      {topNews(view.rows, SHOWN).map((row, i) => (
        <li key={`${i}-${row.title}`}>
          {row.why ? <p className="un-why">{row.why}</p> : null}
          <p className="un-src">
            {row.url ? (
              <a href={row.url} target="_blank" rel="noopener noreferrer">
                {row.title}
                <span className="vh"> (opens in a new tab)</span>
              </a>
            ) : (
              row.title
            )}
            <span>{row.date ? `${row.source}, ${row.date}` : row.source}</span>
          </p>
        </li>
      ))}
    </ul>
  );
}

/**
 * Recent news about one brand on the landing page, each with why it matters. It reads `/api/news/{id}` once on load;
 * the server keeps that answer for 6 hours, so landing traffic adds no model call while it is kept. It never retries by itself.
 */
export function LandingNews({ id, name }: { id: string; name: string }) {
  const [view, setView] = useState<NewsView | null>(null);
  useEffect(() => {
    let live = true;
    api<NewsAnswer>(`/api/news/${encodeURIComponent(id)}`).then((result) => {
      if (live) setView(newsView(result));
    });
    return () => {
      live = false;
    };
  }, [id]);
  return (
    <div className="un-newsbox" aria-busy={view === null}>
      <h3>In the news, and why it matters</h3>
      <Body view={view} name={name} />
    </div>
  );
}
