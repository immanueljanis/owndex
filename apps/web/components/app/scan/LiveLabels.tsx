"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import type { DetectedBrand } from "@owndex/core/detect.ts";
import { PAUSE_COPY, chipPlaces, coverBox, floats, labelLine, labelName, labelParts, tapAction, type Label, type PauseReason, type Rect } from "../../../lib/live-scan.ts";
import type { Size } from "../../../lib/scan.ts";
import { CoinGeckoCredit } from "../../CoinGeckoCredit.tsx";
import { BrandLogo } from "../BrandLogo.tsx";

/** The CoinGecko credit under the camera, while a label shows a price. */
export function PriceCredit({ labels }: { labels: Label[] }) {
  if (!labels.some((l) => !l.leaving && l.brand.priceUsd != null)) return null;
  return (
    <p className="cam-cg">
      <CoinGeckoCredit />
    </p>
  );
}

/** What the chips tell the live scan: the key of the chip being opened, a page opened, a result card asked, a finger down or up. */
type Taps = { opening: string | null; onOpen: (key: string) => void; onCard: (brand: DetectedBrand) => void; onPress: (down: boolean) => void };

/** True for a press or a click with the main button and no modifier key: the one that a `Link` opens in this tab. */
function plain(e: MouseEvent): boolean {
  return !e.button && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

/**
 * The chip of one brand: logo, the product and the name, and a line with the ticker and price or the stock state. A long
 * product name is cut before the brand name is. Every chip opens something (`tapAction`): a matched brand links to its
 * page, which is prefetched while the chip shows, and any other brand opens its result card. A plain press on the link
 * shows a spinner and "Opening…" at once, from the pointer down, so it paints on the frame of the press and not after
 * the click or the navigation. The click then calls `onOpen`, which keeps that state until the page changes. A press
 * that ends without a click, because the pointer is cancelled or drags off the chip, clears it. A finger down on the
 * chip and its lift go to `onPress`.
 */
function Chip({ label, opening, onOpen, onCard, onPress }: { label: Label } & Taps) {
  const [down, setDown] = useState(false);
  const d = label.brand;
  const parts = labelParts(d);
  const name = labelName(d);
  const busy = opening === label.key || down;
  const line = labelLine(d);
  const action = tapAction(d);
  const className = busy ? "tag-chip opening" : "tag-chip";
  const aria = `Open ${d.match?.name ?? parts.name}: ${name}, ${line}`;
  const press = {
    onPointerDown: (e: MouseEvent) => {
      onPress(true);
      if (action.kind === "page" && plain(e)) setDown(true);
    },
    onPointerUp: () => onPress(false),
    onPointerCancel: () => {
      onPress(false);
      setDown(false);
    },
    onPointerLeave: (e: MouseEvent) => {
      onPress(false);
      if (e.buttons) setDown(false);
    },
  };
  const body = (
    <>
      <BrandLogo brand={d.brand ?? d.match?.name ?? d.parentCompany} symbol={d.match?.symbol ?? d.ticker} />
      <span className="tag-t">
        <b>
          {parts.product && <span className="tag-p">{parts.product}</span>}
          {parts.product && <span className="tag-dot"> · </span>}
          <span className="tag-n">{parts.name}</span>
        </b>
        {busy ? (
          <small>
            <i className="spin sm" />
            Opening…
          </small>
        ) : (
          <small>{line}</small>
        )}
      </span>
    </>
  );
  return action.kind === "page" ? (
    <Link
      className={className}
      href={action.href}
      prefetch
      aria-label={aria}
      aria-busy={busy || undefined}
      onClick={(e) => {
        if (plain(e)) onOpen(label.key);
      }}
      {...press}
    >
      {body}
    </Link>
  ) : (
    <button type="button" className={className} aria-label={aria} onClick={() => onCard(d)} {...press}>
      {body}
    </button>
  );
}

/** The size of an element, measured again when it changes. */
function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return { ref, size };
}

/** The box of a label in percent of the view, and `--drop`, the px from the top of the box to a chip inside it. */
function place(rect: Rect, drop: number): CSSProperties {
  return { left: `${rect.left}%`, top: `${rect.top}%`, width: `${rect.width}%`, height: `${rect.height}%`, "--drop": `${drop}px` } as CSSProperties;
}

/**
 * The labels of the live scan over the camera. A brand with a box in view gets a thin corner bracket on its box and a chip
 * next to it (`chipPlaces`). A brand without a box, with a confidence under 0.5, or with a box that the crop of the view
 * hides goes to the tray above the shutter. A label that the latest answer lacks fades out. A screen reader hears the
 * names of each new answer. `taps` goes to each chip.
 */
export function LiveLabels({ labels, frame, ...taps }: { labels: Label[]; frame: Size | null } & Taps) {
  const { ref, size } = useSize();
  const shown = labels.map((label) => {
    const rect = floats(label.brand) && label.brand.box && frame ? coverBox(label.brand.box, frame, size) : null;
    return { label, rect };
  });
  const tray = shown.filter((s) => !s.rect && !s.label.leaving);
  const names = labels.filter((l) => !l.leaving).map((l) => labelName(l.brand));
  const floating = shown.flatMap(({ label, rect }) => (rect ? [{ label, rect }] : []));
  const places = chipPlaces(floating.map((f) => f.rect), size);
  return (
    <>
      <div className="tags" ref={ref}>
        {floating.map(({ label, rect }, i) => {
          const { at, right, drop } = places[i];
          const cls = ["tag", at !== "above" && at, right && "right", label.leaving && "out"].filter(Boolean).join(" ");
          return (
            <div key={label.key} className={cls} style={place(rect, drop)}>
              <i />
              <i />
              <i />
              <i />
              <Chip label={label} {...taps} />
            </div>
          );
        })}
      </div>
      {tray.length > 0 && (
        <div className="tray">
          {tray.map(({ label }) => (
            <Chip key={label.key} label={label} {...taps} />
          ))}
        </div>
      )}
      <p className="sr-only" aria-live="polite">
        {names.length ? `Found ${names.join(", ")}` : ""}
      </p>
    </>
  );
}

/** The paused live scan: a dimmed camera, the reason, and one tap anywhere on it to scan again. */
export function PausedCover({ reason, onResume }: { reason: PauseReason; onResume: () => void }) {
  return (
    <button type="button" className="cam-pause" onClick={onResume}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <path d="M10 8.5v7M14 8.5v7" />
      </svg>
      <b>Tap to keep scanning</b>
      <span>{PAUSE_COPY[reason]}</span>
    </button>
  );
}
