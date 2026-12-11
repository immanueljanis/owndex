import { AppError } from "./http.ts";
import { cached } from "./cache.ts";
import { ATTRIBUTION, cgGet, type Fetch } from "./cg.ts";
import { USDC_MINT, quote as jupiterQuote } from "./jupiter.ts";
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

type Chart = Array<[number, number]>;
type Raw = Record<string, any>;
type Listed = { coinId: string; issuer: string; mint: string };

const BRAND_TTL_MS = 60 * 1000;
const DEGRADED_BRAND_TTL_MS = 10 * 1000;
const QUOTE_PROBE_AMOUNT = 1000000n;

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

function toChart(body: unknown): Chart {
  const chart: Chart = [];
  const points = raw(body).tokenized_prices;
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

async function loadOnchain(mints: string[], doFetch?: Fetch): Promise<Map<string, Raw>> {
  const body = await cgGet<unknown>(`/onchain/networks/solana/tokens/multi/${mints.join(",")}`, {}, { fetch: doFetch });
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
 * Asks for a 1 USDC quote for each version that has a pool, one request after another,
 * because the keyless Jupiter limit is 0.5 requests per second.
 * A version is tradable when a quote returns an output amount above 0.
 * A quote that has no route or throws leaves that version not tradable and never fails the brand.
 * It returns true when at least one quote threw, because a throw is a failed probe and a no-route answer is a real answer.
 */
async function markTradable(versions: Version[], quote: typeof jupiterQuote): Promise<boolean> {
  let threw = false;
  for (const version of versions) {
    if (version.reserveUsd <= 0) continue;
    try {
      const result = await quote({ inputMint: USDC_MINT, outputMint: version.mint, amount: QUOTE_PROBE_AMOUNT });
      version.tradable = result !== null && result.outAmount > 0n;
    } catch {
      version.tradable = false;
      threw = true;
    }
  }
  return threw;
}

/**
 * Reads the holder count series of a token. The default window is 7 days, oldest point first.
 * A CoinGecko failure on this secondary figure gives nulls instead of failing the brand.
 * `failed` is true after UPSTREAM_ERROR, which can pass. It is false after NOT_FOUND, because a token with no chart is a final answer.
 */
async function loadHolders(mint: string, doFetch?: Fetch): Promise<{ now: number | null; before: number | null; failed: boolean }> {
  try {
    const body = await cgGet<unknown>(`/onchain/networks/solana/tokens/${mint}/holders_chart`, {}, { fetch: doFetch });
    const list = raw(raw(raw(body).data).attributes).token_holders_list;
    const counts = (Array.isArray(list) ? list : []).map((point) => toNumber(point?.[1]));
    return { now: counts[counts.length - 1] ?? null, before: counts[0] ?? null, failed: false };
  } catch (err) {
    if (err instanceof AppError && (err.code === "UPSTREAM_ERROR" || err.code === "NOT_FOUND")) {
      return { now: null, before: null, failed: err.code === "UPSTREAM_ERROR" };
    }
    throw err;
  }
}

type BrandDeps = { fetch?: Fetch; quote: typeof jupiterQuote; now: () => number; loadRwaList: typeof loadRwaEntries };

type LoadedBrand = { brand: BrandData; degraded: boolean };

async function loadBrand(id: string, deps: BrandDeps): Promise<LoadedBrand> {
  const list = await deps.loadRwaList({ fetch: deps.fetch });
  if (!list.some((entry) => entry.id === id)) throw new AppError("NOT_FOUND", "Unknown brand");
  const [rwaBody, chartBody] = await Promise.all([
    cgGet<unknown>(`/rwas/${id}`, { tokens: true, tokenized_market_data: true, perps_market_data: true }, { fetch: deps.fetch }),
    cgGet<unknown>(`/rwas/${id}/market_chart`, { days: 365 }, { fetch: deps.fetch }),
  ]);
  const rwa = raw(rwaBody);
  const nowMs = deps.now();
  const chart = toChart(chartBody);
  const ifBought = ifBoughtFrom(chart, nowMs);

  const listed = listSolanaTokens(rwa);
  const onchain = listed.length > 0 ? await loadOnchain(listed.map((t) => t.mint), deps.fetch) : new Map<string, Raw>();
  const versions = listed.map((t) => toVersion(t, onchain.get(t.mint))).sort((a, b) => b.reserveUsd - a.reserveUsd);
  const top = versions[0] && versions[0].reserveUsd > 0 ? versions[0] : null;
  const [holders, probeThrew] = await Promise.all([top ? loadHolders(top.mint, deps.fetch) : null, markTradable(versions, deps.quote)]);

  const market = raw(rwa.tokenized_market_data);
  const perps = raw(rwa.perps_market_data);
  const reserveUsd = top?.reserveUsd ?? 0;
  const brand: BrandData = {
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
    tradable: versions.some((v) => v.tradable),
    attribution: ATTRIBUTION,
  };
  return { brand, degraded: probeThrew || (holders?.failed ?? false) };
}

/**
 * Builds the data of one brand for the preview card and the answer cards, and caches it for 60 seconds.
 * A brand that is built while a Jupiter quote threw or the holders call failed is cached for 10 seconds only,
 * so a short Jupiter 429 does not hold a wrong `tradable: false` for a minute. A quote with no route is a real answer and keeps the 60 seconds.
 * An `id` that is not a lower-case slug throws INVALID_INPUT before any request, because it goes into a request path.
 * An id that is not in the cached RWA list throws NOT_FOUND before any CoinGecko request for that id,
 * so an unknown id costs no upstream call once the list is loaded. A CoinGecko failure throws UPSTREAM_ERROR.
 * Every Solana version of the stock is listed, most liquid first, and only mints that look like Solana addresses are used.
 * The 24 hour change comes from CoinGecko. The 7 day and 1 year changes come from the chart and are null
 * when the chart is shorter than 7 days or shorter than one year.
 * Only versions with a pool are quoted on Jupiter, so a brand with no pool makes no Jupiter call.
 * Holders are read for the most liquid version only, and are null when no version has a pool.
 */
export async function getBrand(id: string, deps: Partial<BrandDeps> = {}): Promise<BrandData> {
  if (!SLUG_ID.test(id)) throw new AppError("INVALID_INPUT", "id must be 1 to 100 characters: a-z, 0-9 and -");
  const resolved: BrandDeps = {
    fetch: deps.fetch,
    quote: deps.quote ?? jupiterQuote,
    now: deps.now ?? Date.now,
    loadRwaList: deps.loadRwaList ?? loadRwaEntries,
  };
  const { brand } = await cached(`brand:${id}`, (r) => (r.degraded ? DEGRADED_BRAND_TTL_MS : BRAND_TTL_MS), () => loadBrand(id, resolved));
  return brand;
}
