import { getBrandMarket } from "../../lib/brand.ts";
import { brandCard, type BrandCard, type Live } from "../../lib/client/landing.ts";
import { BRAND } from "../../components/site/brands.ts";

/** Reads one brand. A failure gives null and is logged, so one brand never stops the page. */
async function load(id: string): Promise<BrandCard | null> {
  try {
    return brandCard(await getBrandMarket(id));
  } catch (err) {
    console.error(`landing: no data for ${id}`, err instanceof Error ? err.message : err);
    return null;
  }
}

/** Reads the five brands that show live numbers on the landing page, all at once. */
export async function loadLive(): Promise<Live> {
  const [ko, aapl, mcd, nflx, meta] = await Promise.all([BRAND.ko, BRAND.aapl, BRAND.mcd, BRAND.nflx, BRAND.meta].map(load));
  return { ko, aapl, mcd, nflx, meta };
}
