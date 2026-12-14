/** CoinGecko ids of the brands that the landing page links to and shows live numbers for. */
export const BRAND = {
  ko: "coca-cola",
  aapl: "apple",
  mcd: "mcdonald-s",
  nflx: "netflix",
  sbux: "starbucks",
  meta: "meta-platforms",
} as const;

/** The app page of a brand. */
export function brandHref(id: string): string {
  return `/app/b/${id}`;
}

/** The Simple Icons logo address of a brand slug, in its own color or in a given hex color. */
export function logoSrc(slug: string, color?: string): string {
  return `https://cdn.simpleicons.org/${slug}${color ? `/${color}` : ""}`;
}
