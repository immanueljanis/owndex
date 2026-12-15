import { AppError } from "./http.ts";
import { cached } from "./cache.ts";
import { ATTRIBUTION, cgGet, type Fetch } from "./cg.ts";
import { MAX_USD, MIN_USD, USDC_MINT, quote as jupiterQuote } from "./jupiter.ts";
import { DAY_MS, SLUG_ID, isSolanaAddress, toNumber, toText } from "./parse.ts";
import { loadRwaList as loadRwaEntries } from "./rwa.ts";

export type LiquidityLevel = "easy" | "ok" | "hard" | "none";

export type Version = {
  coinId: string;
  issuer: string;
  mint: string;
  decimals: number | null;
  priceUsd: number | null;
  reserveUsd: number;
  volume24hUsd: number;
  tradable: boolean;
};

/**
 * What 1 USD put in one year ago is worth now, read from the chart.
 * `sinceFirstPoint` is true when the chart starts less than one year back, so `fromTs` is the first point of the chart.
 */
export type IfBought = { fromTs: number; fromUsd: number; nowUsd: number; sinceFirstPoint: boolean };

export type BrandData = {
  id: string;
  name: string;
  symbol: string;
  image: string | null;
  price: { usd: number | null; change24hPct: number | null; change7dPct: number | null; change1yPct: number | null };
  chart1y: Array<[number, number]>;
  ifBought: IfBought | null;
  versions: Version[];
  liquidity: { mint: string | null; reserveUsd: number; level: LiquidityLevel };
  people: {
    holders: number | null;
    holders7dAgo: number | null;
    perpsVolume24hUsd: number | null;
    perpsOpenInterestUsd: number | null;
  };
  tradable: boolean;
  attribution: typeof ATTRIBUTION;
};

/**
 * The figures behind the five answers of the brand page. They hold numbers, times in milliseconds and flags only, so the client
 * only words them.
 * `change`: the 24 hour, 7 day and year changes in percent. A change with no finite value is null. `year.sinceTs` is null for a
 * full year. For a chart shorter than one year it is the time of the first chart point, and `year.pct` is the change since then.
 * `ifBought`: what `stakeUsd` put in at `sinceTs` (null means one year ago) is worth now (`valueUsd`), and `up` when that is at
 * least the stake. It is null when the chart gives no start price above 0 or no finite price now.
 * `easy`: the liquidity level from 0 (nothing to trade) to 3 (easy), and the USD ready to trade on Solana. A brand that no version
 * can trade is level 0 whatever its pool. `reserveUsd` is null at level 0.
 * `people`: the holders on Solana, the change in holders over 7 days, and the 24 hour perps volume and open interest in USD.
 * `holdersChange7d` is null without a holder or without a count 7 days back. `perpsVolume24hUsd` and `perpsOpenInterestUsd` are
 * null unless they are above 0.
 * `versions`: the number of Solana token versions and their issuers without repeats, most liquid version first.
 */
export type BrandAnswers = {
  change: { day: number | null; week: number | null; year: { pct: number; sinceTs: number | null } | null };
  ifBought: { stakeUsd: number; valueUsd: number; up: boolean; sinceTs: number | null } | null;
  easy: { level: 0 | 1 | 2 | 3; reserveUsd: number | null };
  people: { holders: number | null; holdersChange7d: number | null; perpsVolume24hUsd: number | null; perpsOpenInterestUsd: number | null };
  versions: { count: number; issuers: string[] };
};

/**
 * The body of `GET /api/brand/{id}`: the brand data, the figures of its five answers, and `order`, the USD limits of one buy
 * (`MIN_USD` and `MAX_USD` of packages/core/jupiter.ts, the values that `parseUsd` checks).
 */
export type BrandResponse = BrandData & { answers: BrandAnswers; order: { minUsd: number; maxUsd: number } };

type Chart = Array<[number, number]>;
type Raw = Record<string, any>;
type Listed = { coinId: string; issuer: string; mint: string };

const BRAND_TTL_MS = 60 * 1000;
const RWA_PARAMS = { tokens: true, tokenized_market_data: true, perps_market_data: true, sparkline: true };
const PROBE_TTL_MS = 60 * 1000;
const FAILED_PROBE_TTL_MS = 10 * 1000;
const QUOTE_PROBE_AMOUNT = 1000000n;
const STAKE_USD = 10;
const EASY_LEVEL = { easy: 3, ok: 2, hard: 1, none: 0 } as const;

/**
 * Maps the USD reserve of a pool to the Owndex liquidity level.
 * `easy` is 100000 or more, `ok` is 10000 or more, `hard` is above 0, and `none` is 0.
 */
export function liquidityLevel(reserveUsd: number): LiquidityLevel {
  if (reserveUsd >= 100000) return "easy";
  if (reserveUsd >= 10000) return "ok";
  return reserveUsd > 0 ? "hard" : "none";
}

/**
 * Finds the first chart point at or after one year before `nowMs`, and pairs it with the last point.
 * The chart must be sorted by time, oldest first. An empty chart gives null.
 * A chart that starts after the one-year mark gives its first point and `sinceFirstPoint: true`.
 */
export function ifBoughtFrom(chart: Chart, nowMs: number): IfBought | null {
  const last = chart[chart.length - 1];
  if (!last) return null;
  const cutoff = nowMs - 365 * DAY_MS;
  const from = chart.find(([ts]) => ts >= cutoff) ?? last;
  return { fromTs: from[0], fromUsd: from[1], nowUsd: last[1], sinceFirstPoint: chart[0][0] > cutoff };
}

function raw(value: unknown): Raw {
  return typeof value === "object" && value !== null ? (value as Raw) : {};
}

function percent(from: number, to: number): number | null {
  return from > 0 ? (to / from - 1) * 100 : null;
}

/**
 * Reads one series of a `/rwas/{id}/market_chart` body as `[ms, value]` pairs, in the order of the body. `key` is
 * `tokenized_prices` (the default) or `tokenized_market_caps`. A point whose time or value is not a finite number is dropped.
 */
export function toChart(body: unknown, key: "tokenized_prices" | "tokenized_market_caps" = "tokenized_prices"): Chart {
  const chart: Chart = [];
  const points = raw(body)[key];
  for (const point of Array.isArray(points) ? points : []) {
    const ts = toNumber(point?.[0]);
    const usd = toNumber(point?.[1]);
    if (ts !== null && usd !== null) chart.push([ts, usd]);
  }
  return chart;
}

function change7d(chart: Chart, nowMs: number): number | null {
  const cutoff = nowMs - 7 * DAY_MS;
  const last = chart[chart.length - 1];
  if (!last || chart[0][0] > cutoff) return null;
  const from = chart.find(([ts]) => ts >= cutoff);
  return from ? percent(from[1], last[1]) : null;
}

function listSolanaTokens(rwa: Raw): Listed[] {
  const seen = new Set<string>();
  const listed: Listed[] = [];
  for (const token of Array.isArray(rwa.tokens) ? rwa.tokens : []) {
    const mint = token?.platforms?.solana;
    const coinId = toText(token?.id);
    if (typeof mint !== "string" || !isSolanaAddress(mint) || !coinId || seen.has(mint)) continue;
    seen.add(mint);
    listed.push({ coinId, issuer: toText(token?.issuer_details?.name) ?? "Unknown", mint });
  }
  return listed;
}

function byMintOf(body: unknown): Map<string, Raw> {
  const byMint = new Map<string, Raw>();
  for (const entry of Array.isArray(raw(body).data) ? raw(body).data : []) {
    const attributes = raw(entry?.attributes);
    if (typeof attributes.address === "string") byMint.set(attributes.address, attributes);
  }
  return byMint;
}

function toVersion(listed: Listed, attributes: Raw | undefined): Version {
  return {
    ...listed,
    decimals: toNumber(attributes?.decimals),
    priceUsd: toNumber(attributes?.price_usd),
    reserveUsd: toNumber(attributes?.total_reserve_in_usd) ?? 0,
    volume24hUsd: toNumber(attributes?.volume_usd?.h24) ?? 0,
    tradable: false,
  };
}

/**
 * Asks Jupiter for a 1 USDC quote of one mint. The mint is tradable when the quote returns an output amount above 0.
 * A quote that has no route or throws (a BUSY answer of the quote budget included) gives not tradable and never fails the brand.
 * The answer is cached per mint: 60 seconds for an answer, a no-route answer included, and 10 seconds for a throw,
 * because a throw is a failed probe that can pass, and a no-route answer is a real answer.
 */
async function probe(mint: string, quote: typeof jupiterQuote): Promise<boolean> {
  const { tradable } = await cached(
    `probe:${mint}`,
    (r) => (r.threw ? FAILED_PROBE_TTL_MS : PROBE_TTL_MS),
    async () => {
      try {
        const result = await quote({ inputMint: USDC_MINT, outputMint: mint, amount: QUOTE_PROBE_AMOUNT });
        return { tradable: result !== null && result.outAmount > 0n, threw: false };
      } catch {
        return { tradable: false, threw: true };
      }
    },
  );
  return tradable;
}

/**
 * Returns copies of `versions` with `tradable` set from the probe of each version that has a pool, one request after another,
 * because the keyless Jupiter limit is 0.5 requests per second. A version with no pool is not probed and stays not tradable.
 */
async function markTradable(versions: Version[], quote: typeof jupiterQuote): Promise<Version[]> {
  const marked: Version[] = [];
  for (const version of versions) {
    marked.push(version.reserveUsd > 0 ? { ...version, tradable: await probe(version.mint, quote) } : version);
  }
  return marked;
}

/**
 * Reads the holder count series of a token. The default window is 7 days, oldest point first.
 * A CoinGecko failure on this secondary figure gives nulls instead of failing the brand.
 */
async function loadHolders(mint: string, doFetch?: Fetch): Promise<{ now: number | null; before: number | null }> {
  try {
    const body = await cgGet<unknown>(`/onchain/networks/solana/tokens/${mint}/holders_chart`, {}, { fetch: doFetch, ttlMs: BRAND_TTL_MS });
    const list = raw(raw(raw(body).data).attributes).token_holders_list;
    const counts = (Array.isArray(list) ? list : []).map((point) => toNumber(point?.[1]));
    return { now: counts[counts.length - 1] ?? null, before: counts[0] ?? null };
  } catch (err) {
    if (err instanceof AppError && (err.code === "UPSTREAM_ERROR" || err.code === "NOT_FOUND")) {
      return { now: null, before: null };
    }
    throw err;
  }
}

type BrandDeps = { fetch?: Fetch; quote: typeof jupiterQuote; now: () => number; loadRwaList: typeof loadRwaEntries };

/**
 * The CoinGecko bodies of one brand, read once and shared: `rwa` is `/rwas/{id}` with its tokens, market data, perps data and
 * 7 day sparkline, `chartBody` is the 1 year `/rwas/{id}/market_chart`, and `onchain` is the `tokens/multi` body of every
 * Solana version with its top pools (null when the stock has no Solana version). `versions` are the Solana versions, most
 * liquid first, with every `tradable` flag false.
 */
export type BrandSources = { rwa: Raw; chartBody: unknown; onchain: unknown; versions: Version[] };

/**
 * Reads the CoinGecko bodies of one brand. An id that is not in the cached RWA list throws NOT_FOUND before any CoinGecko
 * request for that id. Each read is cached by `cgGet` for 60 seconds per URL, so `/api/brand/{id}` and `/api/market/{id}`
 * share one request per URL. The caller checks the id format first.
 */
export async function loadBrandSources(id: string, deps: { fetch?: Fetch; loadRwaList: typeof loadRwaEntries }): Promise<BrandSources> {
  const list = await deps.loadRwaList({ fetch: deps.fetch });
  if (!list.some((entry) => entry.id === id)) throw new AppError("NOT_FOUND", "Unknown brand");
  const [rwaBody, chartBody] = await Promise.all([
    cgGet<unknown>(`/rwas/${id}`, RWA_PARAMS, { fetch: deps.fetch, ttlMs: BRAND_TTL_MS }),
    cgGet<unknown>(`/rwas/${id}/market_chart`, { days: 365 }, { fetch: deps.fetch, ttlMs: BRAND_TTL_MS }),
  ]);
  const rwa = raw(rwaBody);
  const listed = listSolanaTokens(rwa);
  const multi = `/onchain/networks/solana/tokens/multi/${listed.map((t) => t.mint).join(",")}`;
  const onchain = listed.length > 0 ? await cgGet<unknown>(multi, { include: "top_pools" }, { fetch: deps.fetch, ttlMs: BRAND_TTL_MS }) : null;
  const byMint = byMintOf(onchain);
  const versions = listed.map((t) => toVersion(t, byMint.get(t.mint))).sort((a, b) => b.reserveUsd - a.reserveUsd);
  return { rwa, chartBody, onchain, versions };
}

async function loadBrand(id: string, deps: Omit<BrandDeps, "quote">): Promise<BrandData> {
  const { rwa, chartBody, versions } = await loadBrandSources(id, deps);
  const nowMs = deps.now();
  const chart = toChart(chartBody);
  const ifBought = ifBoughtFrom(chart, nowMs);
  const top = versions[0] && versions[0].reserveUsd > 0 ? versions[0] : null;
  const holders = top ? await loadHolders(top.mint, deps.fetch) : null;

  const market = raw(rwa.tokenized_market_data);
  const perps = raw(rwa.perps_market_data);
  const reserveUsd = top?.reserveUsd ?? 0;
  return {
    id,
    name: toText(rwa.name) ?? id,
    symbol: (toText(rwa.symbol) ?? id).toUpperCase(),
    image: toText(raw(rwa.image).large),
    price: {
      usd: toNumber(market.current_price),
      change24hPct: toNumber(market.price_change_percentage_24h),
      change7dPct: change7d(chart, nowMs),
      change1yPct: ifBought && !ifBought.sinceFirstPoint ? percent(ifBought.fromUsd, ifBought.nowUsd) : null,
    },
    chart1y: chart,
    ifBought,
    versions,
    liquidity: { mint: top?.mint ?? null, reserveUsd, level: liquidityLevel(reserveUsd) },
    people: {
      holders: holders?.now ?? null,
      holders7dAgo: holders?.before ?? null,
      perpsVolume24hUsd: toNumber(perps.volume_24h),
      perpsOpenInterestUsd: toNumber(perps.open_interest_24h),
    },
    tradable: false,
    attribution: ATTRIBUTION,
  };
}

/**
 * Builds the data of one brand for the preview card and the answer cards. The CoinGecko part is cached for 60 seconds per brand,
 * also when the holders call failed. The `tradable` flags are not part of that cache: each version has its own Jupiter probe,
 * cached per mint for 60 seconds for an answer and 10 seconds for a throw. So a short Jupiter 429 does not hold a wrong
 * `tradable: false` for a minute and does not load the CoinGecko calls of the brand again. A quote with no route is a real answer.
 * Each call returns a new object with new version objects, so the probe flags never reach the cached part.
 * An `id` that is not a lower-case slug throws INVALID_INPUT before any request, because it goes into a request path.
 * An id that is not in the cached RWA list throws NOT_FOUND before any CoinGecko request for that id,
 * so an unknown id costs no upstream call once the list is loaded. A CoinGecko failure throws UPSTREAM_ERROR.
 * Every Solana version of the stock is listed, most liquid first, and only mints that look like Solana addresses are used.
 * The 24 hour change comes from CoinGecko. The 7 day and 1 year changes come from the chart and are null
 * when the chart is shorter than 7 days or shorter than one year.
 * Only versions with a pool are quoted on Jupiter, so a brand with no pool makes no Jupiter call.
 * Holders are read for the most liquid version only, and are null when no version has a pool.
 * Each CoinGecko read is also kept by `cgGet`: an answer for 60 seconds and a failure for 10 seconds. Thus a CoinGecko outage
 * sends one request per read every 10 seconds, not one per load, and does not use up the daily CoinGecko budget.
 */
export async function getBrand(id: string, deps: Partial<BrandDeps> = {}): Promise<BrandData> {
  const brand = await getBrandMarket(id, deps);
  const versions = await markTradable(brand.versions, deps.quote ?? jupiterQuote);
  return { ...brand, versions, tradable: versions.some((v) => v.tradable) };
}

/**
 * The CoinGecko part of a brand only: prices, chart, versions, liquidity and people, with no Jupiter quote.
 * Every `tradable` flag is false, because nothing was checked. It is for pages that show prices only, such as the landing page,
 * so their traffic costs no Jupiter calls. It shares the 60 second brand cache with `getBrand` and returns new version objects,
 * so a caller that changes the result cannot change the cache. Bad and unknown ids fail as in `getBrand`.
 */
export async function getBrandMarket(id: string, deps: Partial<Omit<BrandDeps, "quote">> = {}): Promise<BrandData> {
  if (!SLUG_ID.test(id)) throw new AppError("INVALID_INPUT", "id must be 1 to 100 characters: a-z, 0-9 and -");
  const resolved = { fetch: deps.fetch, now: deps.now ?? Date.now, loadRwaList: deps.loadRwaList ?? loadRwaEntries };
  const brand = await cached(`brand:${id}`, BRAND_TTL_MS, () => loadBrand(id, resolved));
  return { ...brand, versions: brand.versions.map((v) => ({ ...v })) };
}

function finite(n: number | null): number | null {
  return n !== null && Number.isFinite(n) ? n : null;
}

/**
 * The year change: the 1 year change when it exists, else, for a chart shorter than one year, the change since its first point.
 */
function yearChange(brand: Pick<BrandData, "price" | "ifBought">): BrandAnswers["change"]["year"] {
  const pct = finite(brand.price.change1yPct);
  if (pct !== null) return { pct, sinceTs: null };
  const from = brand.ifBought;
  if (from && from.sinceFirstPoint && from.fromUsd > 0 && Number.isFinite(from.nowUsd)) {
    return { pct: (from.nowUsd / from.fromUsd - 1) * 100, sinceTs: from.fromTs };
  }
  return null;
}

function ifBoughtAnswer(from: IfBought | null): BrandAnswers["ifBought"] {
  if (!from || !(from.fromUsd > 0) || !Number.isFinite(from.nowUsd) || from.nowUsd < 0) return null;
  const valueUsd = (STAKE_USD * from.nowUsd) / from.fromUsd;
  return { stakeUsd: STAKE_USD, valueUsd, up: valueUsd >= STAKE_USD, sinceTs: from.sinceFirstPoint ? from.fromTs : null };
}

function positive(n: number | null): number | null {
  return n !== null && n > 0 ? n : null;
}

function peopleAnswer(people: BrandData["people"]): BrandAnswers["people"] {
  const holders = finite(people.holders);
  const before = finite(people.holders7dAgo);
  return {
    holders,
    holdersChange7d: holders !== null && holders > 0 && before !== null ? holders - before : null,
    perpsVolume24hUsd: positive(people.perpsVolume24hUsd),
    perpsOpenInterestUsd: positive(people.perpsOpenInterestUsd),
  };
}

/** Computes the figures of the five answers from the data of a brand. See {@link BrandAnswers} for each rule. */
export function brandAnswers(brand: BrandData): BrandAnswers {
  const level = brand.tradable ? EASY_LEVEL[brand.liquidity.level] : 0;
  const reserveUsd = brand.liquidity.reserveUsd;
  return {
    change: { day: finite(brand.price.change24hPct), week: finite(brand.price.change7dPct), year: yearChange(brand) },
    ifBought: ifBoughtAnswer(brand.ifBought),
    easy: { level, reserveUsd: level > 0 && reserveUsd > 0 ? reserveUsd : null },
    people: peopleAnswer(brand.people),
    versions: { count: brand.versions.length, issuers: [...new Set(brand.versions.map((v) => v.issuer))] },
  };
}

/** The body of `GET /api/brand/{id}`: the brand as `getBrand` gives it, with its answers and the buy limits. */
export function brandResponse(brand: BrandData): BrandResponse {
  return { ...brand, answers: brandAnswers(brand), order: { minUsd: MIN_USD, maxUsd: MAX_USD } };
}
