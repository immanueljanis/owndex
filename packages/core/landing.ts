import { brandAnswers, getBrandMarket } from "./brand.ts";
import { cached } from "./cache.ts";
import { brandCard, type BrandCard, type Live } from "./landing-view.ts";
import { BRAND, type BrandKey } from "./landing-brands.ts";

const FULL_TTL_MS = 5 * 60 * 1000;
const PARTIAL_TTL_MS = 30 * 1000;
const WAIT_MS = 3500;

/**
 * Reads one landing brand, with the figures of the brand page answers that need no Jupiter quote.
 * A failure or a missing price gives null and one log line, so one brand never stops the others.
 */
async function card(id: string): Promise<BrandCard | null> {
  try {
    const data = await getBrandMarket(id);
    const result = brandCard(data);
    if (!result) {
      console.warn(`landing: no price for ${id}`);
      return null;
    }
    const { change, ifBought, people } = brandAnswers(data);
    return { ...result, answers: { change, ifBought, people } };
  } catch (err) {
    console.error(`landing: no data for ${id}`, err instanceof Error ? err.message : err);
    return null;
  }
}

/** Gives the card of `id`, or null when it takes longer than `waitMs`. The slow load still ends and fills the brand cache. */
async function within(id: string, waitMs: number): Promise<BrandCard | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), waitMs);
  });
  try {
    return await Promise.race([card(id), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The landing cards, one per brand in `BRAND`, read from CoinGecko with no Jupiter quote.
 * Each card is kept on its own for five minutes, or for 30 seconds when it is null, so a missing brand is read again soon
 * and the other brands are not. A brand that takes longer than `waitMs` (3.5 seconds) gives null, so one slow brand never
 * holds the page past its own time limit. The ids are fixed here, so any amount of landing traffic costs at most one load
 * of each healthy brand per five minutes and one load of each missing brand per 30 seconds.
 */
export async function loadLanding(waitMs = WAIT_MS): Promise<Live> {
  const keys = Object.keys(BRAND) as BrandKey[];
  const cards = await Promise.all(
    keys.map((key) => cached(`landing:${key}`, (value: BrandCard | null) => (value ? FULL_TTL_MS : PARTIAL_TTL_MS), () => within(BRAND[key], waitMs))),
  );
  return Object.fromEntries(keys.map((key, i) => [key, cards[i]])) as Live;
}
