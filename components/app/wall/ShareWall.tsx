"use client";

import { useEffect, useState } from "react";
import { drawShareCard, shareBrands, shareHeadline, type ShareBrand } from "../../../lib/client/share-card.ts";
import type { Tile } from "../../../lib/client/wall.ts";
import "./share.css";

const FILE_NAME = "owndex-brands.png";

const SHARE_ICON = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
  </svg>
);

type Card = { key: string; blob: Blob | null };

/** Saves `blob` as a PNG file through a temporary link. */
function download(blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = FILE_NAME;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * The share action of the wall. It draws the card image of the owned brands as soon as the wall shows them, so a tap shares
 * at once and the browser keeps the tap as the reason for the share sheet. It uses the Web Share API with the PNG file where
 * the browser can share files, else it downloads the PNG. With no owned brand it shows nothing.
 */
export function ShareWall({ tiles }: { tiles: Tile[] }) {
  const key = JSON.stringify(shareBrands(tiles));
  const [card, setCard] = useState<Card | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const ready = card?.key === key ? card : null;

  useEffect(() => {
    const brands = JSON.parse(key) as ShareBrand[];
    if (brands.length === 0) return;
    let live = true;
    drawShareCard(brands, location.host).then(
      (blob) => live && setCard({ key, blob }),
      () => live && setCard({ key, blob: null }),
    );
    return () => {
      live = false;
    };
  }, [key, attempt]);

  useEffect(() => {
    if (!ready?.blob) return;
    const url = URL.createObjectURL(ready.blob);
    setPreview(url);
    return () => {
      URL.revokeObjectURL(url);
      setPreview(null);
    };
  }, [ready?.blob]);

  const count = (JSON.parse(key) as ShareBrand[]).length;
  if (count === 0) return null;

  async function share(blob: Blob) {
    setNote(null);
    const file = new File([blob], FILE_NAME, { type: "image/png" });
    const data: ShareData = { files: [file], title: "My Owndex brands", text: shareHeadline(count) };
    if (navigator.canShare?.(data)) {
      try {
        await navigator.share(data);
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    }
    download(blob);
    setNote("The image is saved to your downloads.");
  }

  const failed = ready !== null && ready.blob === null;
  return (
    <section className="sw" aria-labelledby="sw-title">
      <div className={`sw-thumb${preview ? "" : " skel"}`}>{preview && <img src={preview} alt="Preview of the share image" width={64} height={80} />}</div>
      <div className="sw-text">
        <h2 id="sw-title">Share what you own</h2>
        <p>An image of your brand logos. No amounts and no wallet address.</p>
      </div>
      {failed ? (
        <button
          type="button"
          className="sw-go"
          onClick={() => {
            setCard(null);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      ) : (
        <button type="button" className="sw-go" disabled={!ready?.blob} aria-busy={!ready} onClick={() => ready?.blob && void share(ready.blob)}>
          {SHARE_ICON}
          {ready ? "Share" : "Preparing"}
        </button>
      )}
      <p className="sw-note" role="status">
        {failed ? "We could not make the image." : note}
      </p>
    </section>
  );
}
