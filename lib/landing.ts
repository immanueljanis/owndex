import { getBrandMarket } from "./brand.ts";
import { cached } from "./cache.ts";
import { brandCard, type BrandCard, type Live } from "./client/landing.ts";
import { BRAND, type BrandKey } from "../components/site/brands.ts";

const FULL_TTL_MS = 5 * 60 * 1000;
const PARTIAL_TTL_MS = 30 * 1000;

/** Reads one landing brand. A failure gives null and one log line, so one brand never stops the others. */
async function card(id: string): Promise<BrandCard | null> {
  try {
    return brandCard(await getBrandMarket(id));
  } catch (err) {
    console.error(`landing: no data for ${id}`, err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * The landing cards, one per brand in `BRAND`, read from CoinGecko with no Jupiter quote.
 * The whole set is kept for five minutes, or for 30 seconds when a card is missing, so a CoinGecko gap heals soon.
 * The ids are fixed here, so any amount of landing traffic costs at most one load of each brand per 30 seconds,
 * and one per five minutes while CoinGecko answers for every brand.
 */
export function loadLanding(): Promise<Live> {
  return cached(
    "landing",
    (live: Live) => (Object.values(live).includes(null) ? PARTIAL_TTL_MS : FULL_TTL_MS),
    async () => {
      const keys = Object.keys(BRAND) as BrandKey[];
      const cards = await Promise.all(keys.map((key) => card(BRAND[key])));
      return Object.fromEntries(keys.map((key, i) => [key, cards[i]])) as Live;
    },
  );
}
