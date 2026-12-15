"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";
import { api } from "../../../lib/api.ts";
import { SAMPLES } from "../../../lib/scan.ts";
import type { RwaEntry } from "@owndex/core/rwa.ts";
import { BrandLogo } from "../BrandLogo.tsx";
import { PhotoButton } from "./Ways.tsx";

type Search = { results: RwaEntry[] };
type Status = { kind: "idle" } | { kind: "loading" } | { kind: "done"; term: string; rows: RwaEntry[] } | { kind: "error"; message: string };

const MAX_LENGTH = 60;
const DEBOUNCE_MS = 250;
const IDLE: Status = { kind: "idle" };
const LOADING: Status = { kind: "loading" };

function searchPath(term: string): string {
  return `/api/search?q=${encodeURIComponent(term)}`;
}

/**
 * The name search: a field with live results, three sample names and a photo upload.
 * The field waits 250 ms after the last key. The Find button searches at once.
 * A result row opens the brand page. A sample name runs a search and opens the first brand.
 */
export function FindBox({ onFile, busy = false }: { onFile: (file: File) => void; busy?: boolean }) {
  const router = useRouter();
  const id = useId();
  const [q, setQ] = useState("");
  const [now, setNow] = useState("");
  const [status, setStatus] = useState<Status>(IDLE);
  const [opening, setOpening] = useState<string | null>(null);
  const [sampleError, setSampleError] = useState<string | null>(null);

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setStatus(IDLE);
      return;
    }
    let stale = false;
    const timer = setTimeout(
      async () => {
        setStatus((s) => (s.kind === "done" ? s : LOADING));
        const r = await api<Search>(searchPath(term));
        if (!stale) setStatus(r.ok ? { kind: "done", term, rows: r.data.results } : { kind: "error", message: r.error.message });
      },
      term === now ? 0 : DEBOUNCE_MS,
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [q, now]);

  function submit(e: FormEvent) {
    e.preventDefault();
    setNow(q.trim());
  }

  async function openSample(sample: (typeof SAMPLES)[number]) {
    if (opening) return;
    setOpening(sample.label);
    setSampleError(null);
    const r = await api<Search>(searchPath(sample.query));
    const first = r.ok ? r.data.results[0] : undefined;
    if (first) {
      router.push(`/app/b/${encodeURIComponent(first.id)}`);
      return;
    }
    setSampleError(r.ok ? `We could not open ${sample.label} right now. Try typing the name.` : r.error.message);
    setOpening(null);
  }

  return (
    <>
      <form className="search" role="search" onSubmit={submit}>
        <label htmlFor={id} className="sr-only">
          Brand name
        </label>
        <input id={id} value={q} onChange={(e) => setQ(e.target.value)} maxLength={MAX_LENGTH} placeholder="Nike, Starbucks, Apple…" autoComplete="off" enterKeyHint="search" />
        <button type="submit">Find</button>
      </form>
      <div className="find-out" aria-live="polite">
        {status.kind === "loading" && (
          <p className="note">
            <span className="spin sm" />
            Searching…
          </p>
        )}
        {status.kind === "error" && <p className="note err">{status.message}</p>}
        {status.kind === "done" && status.rows.length === 0 && (
          <p className="note">We could not find “{status.term}”. Try the company name, like Nike or Starbucks.</p>
        )}
        {status.kind === "done" && status.rows.length > 0 && (
          <ul className="res-list">
            {status.rows.map((row) => (
              <li key={row.id}>
                <Link className="res-row" href={`/app/b/${encodeURIComponent(row.id)}`}>
                  <BrandLogo brand={row.name} symbol={row.symbol} />
                  <span className="res-t">
                    <b>{row.name}</b>
                    <small>{row.assetType === "etf" ? `${row.symbol} · fund` : row.symbol}</small>
                  </span>
                  <i aria-hidden="true">→</i>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {opening && (
          <p className="note">
            <span className="spin sm" />
            Opening {opening}…
          </p>
        )}
        {sampleError && <p className="note err">{sampleError}</p>}
      </div>
      <div className="k find-k">Or try a name</div>
      <div className="samples">
        {SAMPLES.map((s) => (
          <button key={s.label} type="button" className="sample" disabled={opening !== null} onClick={() => void openSample(s)}>
            <BrandLogo brand={s.label} symbol={s.symbol} />
            <span>
              <span className="sr-only">Try </span>
              {s.label}
            </span>
          </button>
        ))}
      </div>
      <PhotoButton className="way wide" onFile={onFile} disabled={busy}>
        Upload a photo
      </PhotoButton>
    </>
  );
}
