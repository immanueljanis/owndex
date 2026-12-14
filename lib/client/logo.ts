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
export function slugOf(brand: string | null | undefined, symbol: string | null | undefined): string | null {
  const base = symbol?.toUpperCase().replace(/X$/, "");
  if (base && BY_SYMBOL[base]) return BY_SYMBOL[base];
  const s = brand?.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");
  return s || null;
}
