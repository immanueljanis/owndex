"use client";

import { useState } from "react";

const BY_SYMBOL: Record<string, string> = {
  KO: "cocacola",
  MCD: "mcdonalds",
  AAPL: "apple",
  META: "meta",
  GOOGL: "google",
  GOOG: "google",
  NFLX: "netflix",
  SBUX: "starbucks",
  NKE: "nike",
  PEP: "pepsi",
  WMT: "walmart",
  NVDA: "nvidia",
  TSLA: "tesla",
  AMZN: "amazon",
  MSFT: "microsoft",
  SPOT: "spotify",
};

/** The Simple Icons slug of a brand: its name in lower case without spaces or marks, the shape that `/api/logo/{slug}` accepts. */
function slugOf(brand: string | null | undefined, symbol: string | null | undefined): string | null {
  const base = symbol?.toUpperCase().replace(/X$/, "");
  if (base && BY_SYMBOL[base]) return BY_SYMBOL[base];
  const s = brand?.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
  return s || null;
}

type Props = { brand?: string | null; symbol?: string | null; image?: string | null; size?: "" | "sm" | "lg" | "xl" };

/**
 * Brand logo: the Simple Icons logo through `/api/logo/{slug}` first, then the CoinGecko image, then the first letter.
 * Each failed image moves to the next source, so a logo that the API answers with an error shows the next one.
 */
export function BrandLogo({ brand, symbol, image, size = "" }: Props) {
  const slug = slugOf(brand, symbol);
  const sources = [slug ? `/api/logo/${slug}` : null, image ?? null].filter((s): s is string => !!s);
  const [i, setI] = useState(0);
  const src = sources[i];
  const letter = (brand || symbol || "?").trim().charAt(0).toUpperCase();
  return (
    <span className={`lg ${size}`.trim()} aria-hidden="true">
      {src ? <img src={src} alt="" width={40} height={40} onError={() => setI(i + 1)} /> : <b className="lg-letter">{letter}</b>}
    </span>
  );
}
