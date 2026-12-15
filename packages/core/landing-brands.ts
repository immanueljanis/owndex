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

/**
 * Brands whose Simple Icons mark is one flat color while the official mark has several: Google's four-color G and the
 * Mastercard circles. Their official artwork sits in `apps/web/public/logos`.
 */
const OWN_MARK: Record<string, string> = { google: "/logos/google.svg", mastercard: "/logos/mastercard.svg" };

/** Simple Icons marks whose CDN color does not show on a white page: Sony's wordmark comes white, its official color is black. */
const MARK_COLOR: Record<string, string> = { sony: "000000" };

/** The logo address of a brand on the landing page: the official artwork when Simple Icons cannot draw it, else {@link logoSrc}. */
export function markSrc(slug: string): string {
  return OWN_MARK[slug] ?? logoSrc(slug, MARK_COLOR[slug]);
}
