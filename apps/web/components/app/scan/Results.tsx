"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import type { ApiError } from "../../../lib/api.ts";
import { labelParts, notSure } from "../../../lib/live-scan.ts";
import { guessLine, parentLine, searchFirst } from "../../../lib/scan.ts";
import { usd } from "../../../lib/format.ts";
import type { DetectedBrand } from "@owndex/core/detect.ts";
import { BrandLogo } from "../BrandLogo.tsx";
import { NameLink, PhotoButton } from "./Ways.tsx";

type Actions = { onAgain: () => void; againLabel: string; onFile: (file: File) => void; findHref?: string };

function Retry({ onAgain, againLabel, onFile, findHref }: Actions) {
  return (
    <div className="stack">
      <button type="button" className="btn" onClick={onAgain}>
        {againLabel}
      </button>
      <div className="ways">
        {findHref && <NameLink href={findHref} />}
        <PhotoButton onFile={onFile}>Use a photo</PhotoButton>
      </div>
    </div>
  );
}

/**
 * The answer for one brand, from a photo or a tapped label. The server picks the screen through `kind`. `buyable` and
 * `not-buyable` show the brand card with a link to the brand page, `not-buyable` with a "Not buyable on Solana yet" line.
 * `no-stock` shows the brand with "No tokenized stock for this brand yet" and how to try again; under confidence 0.5 it
 * shows the guess with a "Not sure" note instead, because the server looks for no stock then. `unknown` shows how to try
 * again. The heading takes focus so a screen reader reads the answer.
 */
export function DetectResult({ result: d, ...actions }: { result: DetectedBrand } & Actions) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);

  const match = d.kind === "buyable" || d.kind === "not-buyable" ? d.match : null;
  if (match) {
    const parent = parentLine(d);
    const guess = guessLine(d);
    return (
      <div className="fade">
        <div className="band hero-res">
          <BrandLogo brand={d.brand ?? match.name} symbol={match.symbol} size="xl" />
          <div className="k">{d.brand ? `${match.name} · ${match.symbol}` : match.symbol}</div>
          <h1 className="res-h" ref={heading} tabIndex={-1}>
            {d.brand ?? match.name}
          </h1>
          {parent && <p className="sub">{parent}</p>}
          {guess && <div className="guess">{guess}</div>}
        </div>
        <div className="narrow card found-r">
          {d.priceUsd != null && (
            <div className="price-card">
              <div>
                <div className="k">{match.symbol}, 1 share</div>
                <div className="big">{usd(d.priceUsd)}</div>
              </div>
            </div>
          )}
          {d.kind === "not-buyable" && (
            <p className="note warn">Not buyable on Solana yet. You can still see what {match.name} does, its price and its news.</p>
          )}
          <div className="stack res-go">
            <Link className="btn" href={`/app/b/${encodeURIComponent(match.id)}`}>
              Open {match.name}
            </Link>
            <button type="button" className="btn line" onClick={actions.onAgain}>
              {actions.againLabel}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const parent = parentLine(d);
  const named = d.kind === "no-stock";
  const unsure = named && notSure(d);
  return (
    <div className="fade narrow res-none">
      <div className="band hero-res">
        <div className="lg xl dash" aria-hidden="true">
          <span className="res-q">?</span>
        </div>
        <h2 className="res-h" ref={heading} tabIndex={-1}>
          {named ? labelParts(d).name : "Not sure what that is"}
        </h2>
        {unsure && <div className="guess">Not sure: this is our best guess</div>}
        <p className="sub">
          {unsure
            ? "Hold the camera closer to the logo and scan again, or search the name."
            : named
              ? `No tokenized stock for this brand yet.${parent ? ` ${parent}.` : ""}`
              : "Try a clearer photo of the logo or the pack, type the name, or use a photo."}
        </p>
      </div>
      <div className="card">
        <Retry {...actions} />
      </div>
    </div>
  );
}

/** An error from the API client. For the day limit and a missing photo setup it offers the name search first. */
export function ErrorNote({ error, findHref }: { error: ApiError; findHref?: string }) {
  return (
    <div className="stack scan-err">
      <p className="note err" role="alert">
        {error.message}
      </p>
      {findHref && searchFirst(error.code) && (
        <Link className="btn blue" href={findHref}>
          Type a name instead
        </Link>
      )}
    </div>
  );
}
