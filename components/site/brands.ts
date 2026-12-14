/** CoinGecko ids of the brands that the landing page links to and shows live numbers for, keyed by lower-case ticker. */
export const BRAND = {
  ko: "coca-cola",
  aapl: "apple",
  mcd: "mcdonald-s",
  nflx: "netflix",
  sbux: "starbucks",
  meta: "meta-platforms",
  spot: "spotify",
  nke: "nike",
  tsla: "tesla",
  googl: "alphabet-class-a",
  nvda: "nvidia",
} as const;

/** The key of one landing brand. */
export type BrandKey = keyof typeof BRAND;

/** The app page of a brand. */
export function brandHref(id: string): string {
  return `/app/b/${id}`;
}

/** The logo address of a Simple Icons slug through the API, in its own color or in a given color of 6 hex digits. */
export function logoSrc(slug: string, color?: string): string {
  return `/api/logo/${slug}${color ? `?color=${color}` : ""}`;
}
