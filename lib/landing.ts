import { getBrandMarket } from "./brand.ts";
import { brandCard, type BrandCard, type Live } from "./client/landing.ts";
import { BRAND } from "../components/site/brands.ts";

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
 * The five landing cards, read from CoinGecko with no Jupiter quote.
 * The ids are fixed here and each brand is cached for 60 seconds, so any amount of landing traffic costs at most five brand loads a minute.
 */
export async function loadLanding(): Promise<Live> {
  const [ko, aapl, mcd, nflx, meta] = await Promise.all([BRAND.ko, BRAND.aapl, BRAND.mcd, BRAND.nflx, BRAND.meta].map(card));
  return { ko, aapl, mcd, nflx, meta };
}
