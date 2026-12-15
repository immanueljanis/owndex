import { cleanText } from "./ai.ts";
import { loadBrandSources, toChart, type Version } from "./brand.ts";
import { ATTRIBUTION, cgGet, type Fetch } from "./cg.ts";
import { AppError } from "./http.ts";
import { downsample } from "./landing-view.ts";
import { isNewsImageUrl } from "./news-image.ts";
import { DAY_MS, SLUG_ID, isRecord, toNumber, toText } from "./parse.ts";
import { loadRwaList as loadRwaEntries } from "./rwa.ts";

/** A series for a small chart: at most a few dozen values, evenly spread and oldest first, from `fromTs` to `toTs` in ms. */
export type Series = { fromTs: number; toTs: number; values: number[] };

/**
 * What the token of one version is, from the description of its issuer. `backed` is true when the issuer
 * text claims a 1:1 backing, and `dividends` when it says that dividends are reinvested. `quote` is the issuer sentence that
 * says what the token gives, cut to 240 characters. The text is read only when GeckoTerminal marks the token as verified,
 * else both flags are false and `quote` is null. `website` is the first https site of the issuer, or null.
 */
export type HoldingNote = { symbol: string | null; issuer: string; backed: boolean; dividends: boolean; quote: string | null; website: string | null };

/**
 * The price around today: the 30 day and 200 day changes in percent (null when not finite), the lowest and highest price of
 * the 1 year chart with the price now (both ends include the price now), and the 7 day price line with at most 56 points.
 */
export type PriceContext = {
  change30dPct: number | null;
  change200dPct: number | null;
  range1y: { lowUsd: number; highUsd: number; nowUsd: number } | null;
  spark7d: number[];
};

/**
 * How much money moves the price of one version by 2 % on Solana: the sum of `cost_to_move_up_usd` over
 * its Solana pools, the bid and ask spread of its deepest pool in percent, and the names of those pools' venues, deepest
 * first. `venueCount` counts every venue that trades any version of the stock, on any chain.
 */
export type Impact = { costUp2PctUsd: number | null; spreadPct: number | null; solanaVenues: string[]; venueCount: number };

/** Trades of the last 24 hours in the main Solana pool of each version: buys, sells and the unique traders of each pool, added up. */
export type Activity = { buys: number; sells: number; traders: number };

/** The issuer of one version: its name, its logo (a CoinGecko image url), its market cap and 24 hour volume in USD, and its token count. */
export type IssuerCard = { name: string; logo: string | null; marketCapUsd: number | null; volume24hUsd: number | null; tokens: number };

/** What one Solana version is, who issues it and how much money moves its price. The client shows the version that Owndex buys. */
export type VersionMarket = { mint: string; holding: HoldingNote; issuer: IssuerCard | null; impact: Impact | null };

/**
 * The holders of the Solana versions with a pool, added up. `count` adds the holder count of each version, and `versions` says
 * how many versions it adds up, so a wallet that holds two of them counts twice. `series` adds their holder histories on the
 * dates that all of them share. It is null when a history is missing or fewer than 2 dates are shared.
 */
export type Holders = { count: number; versions: number; series: Series | null };

/**
 * The body of `GET /api/market/{id}`. `versions` holds the Solana versions with a pool, most liquid first, at most 3, or the
 * first version when none has a pool. `adoption.holders` adds up the holders of the versions with a pool in `versions`.
 * Each part is null when its data is missing or its read failed.
 */
export type MarketView = {
  id: string;
  versions: VersionMarket[];
  price: PriceContext;
  adoption: { marketCap: Series | null; holders: Holders | null };
  activity: Activity | null;
  attribution: typeof ATTRIBUTION;
};

type Raw = Record<string, any>;

const SERIES_POINTS = 52;
const SPARK_POINTS = 56;
const QUOTE_LENGTH = 240;
const INFO_TTL_MS = DAY_MS;
const TICKERS_TTL_MS = 5 * 60 * 1000;
const HOLDERS_TTL_MS = 6 * 60 * 60 * 1000;
const ISSUER_TTL_MS = DAY_MS;
const MAX_VERSIONS = 3;
const BACKED = /backed (?:1:1|one[- ]to[- ]one)|1:1[- ]backed/i;
const DIVIDENDS = /reinvest\w* (?:any |all )?dividends/i;
const SAYS_WHAT = /backed|1:1|exposure|legal claim|represents|tracks/i;

function raw(value: unknown): Raw {
  return isRecord(value) ? (value as Raw) : {};
}

/** Keeps at most `max` evenly spread points of `[ms, value]` pairs sorted by time. Fewer than 2 points give null. */
export function seriesOf(points: Array<[number, number]>, max = SERIES_POINTS): Series | null {
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  if (sorted.length < 2) return null;
  return { fromTs: sorted[0][0], toTs: sorted[sorted.length - 1][0], values: downsample(sorted.map(([, v]) => v), max) };
}

/**
 * The price context from the `/rwas/{id}` body and the 1 year price chart. The price now is `current_price`, else the last
 * chart point. A range needs a price now and at least one chart point above 0.
 */
export function priceContext(rwa: unknown, chart: Array<[number, number]>): PriceContext {
  const market = raw(raw(rwa).tokenized_market_data);
  const prices = chart.map(([, usd]) => usd).filter((usd) => usd > 0);
  const nowUsd = toNumber(market.current_price) ?? prices[prices.length - 1] ?? null;
  const spark = raw(market.sparkline_in_7d).price;
  return {
    change30dPct: toNumber(market.price_change_percentage_30d_in_currency),
    change200dPct: toNumber(market.price_change_percentage_200d_in_currency),
    range1y: nowUsd !== null && nowUsd > 0 && prices.length > 0 ? { lowUsd: Math.min(nowUsd, ...prices), highUsd: Math.max(nowUsd, ...prices), nowUsd } : null,
    spark7d: downsample((Array.isArray(spark) ? spark : []).map(toNumber).filter((v): v is number => v !== null && v > 0), SPARK_POINTS),
  };
}

/** The holder counts of a `holders_chart` body (`[iso time, count]` pairs) as `[ms, count]` pairs, oldest first. Bad points drop. */
export function holderPoints(body: unknown): Array<[number, number]> {
  const list = raw(raw(raw(body).data).attributes).token_holders_list;
  const points: Array<[number, number]> = [];
  for (const point of Array.isArray(list) ? list : []) {
    const ts = typeof point?.[0] === "string" ? Date.parse(point[0]) : NaN;
    const holders = toNumber(point?.[1]);
    if (Number.isFinite(ts) && holders !== null && holders >= 0) points.push([ts, holders]);
  }
  return points.sort((a, b) => a[0] - b[0]);
}

/**
 * Adds up the holders of versions from the `/info` body and the `holders_chart?days=max` body of each. The count of a version
 * is `holders.count` of its info, which is newer than the weekly history, else the last point of its history. A version with
 * no count gives null, because a total without it would look whole. A missing history leaves only the line out.
 */
export function holdersTotal(versions: Array<{ info: unknown; chart: unknown }>): Holders | null {
  const histories = versions.map((v) => holderPoints(v.chart));
  const counts = versions
    .map((v, i) => {
      const count = toNumber(raw(raw(raw(raw(v.info).data).attributes).holders).count);
      return count !== null && count >= 0 ? count : (histories[i].at(-1)?.[1] ?? null);
    })
    .filter((count): count is number => count !== null);
  if (versions.length === 0 || counts.length < versions.length) return null;
  const sums = new Map(histories[0]);
  for (const history of histories.slice(1)) {
    const byTs = new Map(history);
    for (const [ts, sum] of sums) {
      const value = byTs.get(ts);
      if (value === undefined) sums.delete(ts);
      else sums.set(ts, sum + value);
    }
  }
  return {
    count: counts.reduce((total, count) => total + count, 0),
    versions: versions.length,
    series: seriesOf([...sums]),
  };
}

/**
 * Adds up the 24 hour trades of the pools in the `included` part of a `tokens/multi?include=top_pools` body whose base or
 * quote token is one of `mints`. Each pool counts once. A wallet that trades in two pools counts as two traders. A count that
 * is not a number from 0 counts as 0. No such pool gives null.
 */
export function activityOf(body: unknown, mints: string[]): Activity | null {
  const ids = new Set(mints.map((mint) => `solana_${mint}`));
  const seen = new Set<string>();
  const total: Activity = { buys: 0, sells: 0, traders: 0 };
  for (const pool of Array.isArray(raw(body).included) ? raw(body).included : []) {
    const links = raw(pool?.relationships);
    const ours = ids.has(raw(raw(links.base_token).data).id) || ids.has(raw(raw(links.quote_token).data).id);
    if (pool?.type !== "pool" || typeof pool.id !== "string" || !ours || seen.has(pool.id)) continue;
    seen.add(pool.id);
    const day = raw(raw(raw(pool.attributes).transactions).h24);
    total.buys += Math.max(0, toNumber(day.buys) ?? 0);
    total.sells += Math.max(0, toNumber(day.sells) ?? 0);
    total.traders += Math.max(0, toNumber(day.unique_traders) ?? 0);
  }
  return seen.size > 0 ? total : null;
}

/**
 * The price impact from a `/rwas/{id}/tickers?depth=true` body. A ticker flagged `is_anomaly` or `is_stale` is dropped.
 * A Solana pool of `mint` is a ticker whose base or target is that address: CoinGecko gives DEX pairs as addresses in upper
 * case, and CEX pairs as symbols, so the match ignores case. A body with no usable ticker gives null.
 */
export function impactOf(body: unknown, mint: string | null): Impact | null {
  const tickers = (Array.isArray(raw(body).tickers) ? raw(body).tickers : []).filter(
    (t: unknown) => isRecord(t) && t.is_anomaly !== true && t.is_stale !== true,
  ) as Raw[];
  const venues = new Set(tickers.map((t) => toText(raw(t.market).name)).filter((name): name is string => name !== null));
  if (venues.size === 0) return null;
  const address = mint?.toUpperCase();
  const pools = tickers
    .filter((t) => address !== undefined && [t.base, t.target].some((side) => typeof side === "string" && side.toUpperCase() === address))
    .map((t) => ({ name: toText(raw(t.market).name), cost: toNumber(t.cost_to_move_up_usd), spread: toNumber(t.bid_ask_spread_percentage) }))
    .filter((p) => p.cost !== null && p.cost > 0)
    .sort((a, b) => (b.cost ?? 0) - (a.cost ?? 0));
  const deepest = pools[0];
  return {
    costUp2PctUsd: deepest ? pools.reduce((sum, p) => sum + (p.cost ?? 0), 0) : null,
    spreadPct: deepest && deepest.spread !== null && deepest.spread >= 0 ? deepest.spread : null,
    solanaVenues: [...new Set(pools.map((p) => p.name).filter((name): name is string => name !== null))],
    venueCount: venues.size,
  };
}

/** The holding note of `version` from its `/onchain/networks/solana/tokens/{mint}/info` body. See {@link HoldingNote}. */
export function holdingOf(body: unknown, version: Pick<Version, "issuer">): HoldingNote {
  const info = raw(raw(raw(body).data).attributes);
  const text = info.gt_verified === true && typeof info.description === "string" ? cleanText(info.description, 4000).replace(/^["“]|["”]$/g, "") : "";
  const said = text.split(/(?<=[.!?])\s+/).find((sentence) => SAYS_WHAT.test(sentence));
  const website = (Array.isArray(info.websites) ? info.websites : []).find((site: unknown) => URL.parse(String(site))?.protocol === "https:");
  return {
    symbol: toText(info.symbol) ? cleanText(info.symbol, 20) : null,
    issuer: version.issuer,
    backed: BACKED.test(text),
    dividends: DIVIDENDS.test(text),
    quote: said ? Array.from(said).slice(0, QUOTE_LENGTH).join("") : null,
    website: website ? String(website) : null,
  };
}

/** The issuer card from a `/rwas/issuers/{id}` body, or null without a name. The logo must be a CoinGecko image url. */
export function issuerOf(body: unknown): IssuerCard | null {
  const issuer = raw(body);
  const name = toText(issuer.name);
  if (!name) return null;
  const logo = raw(issuer.image).small;
  return {
    name: cleanText(name, 60),
    logo: isNewsImageUrl(logo) ? logo : null,
    marketCapUsd: toNumber(issuer.market_cap),
    volume24hUsd: toNumber(issuer.volume_24h),
    tokens: Array.isArray(issuer.tokens) ? issuer.tokens.length : 0,
  };
}

/** Reads a secondary CoinGecko figure: a failure (UPSTREAM_ERROR or NOT_FOUND) gives null. A BUSY answer passes on. */
async function secondary(path: string, params: Record<string, string | number | boolean>, ttlMs: number, doFetch?: Fetch): Promise<unknown> {
  try {
    return await cgGet<unknown>(path, params, { fetch: doFetch, ttlMs });
  } catch (err) {
    if (err instanceof AppError && (err.code === "UPSTREAM_ERROR" || err.code === "NOT_FOUND")) return null;
    throw err;
  }
}

function issuerIdOf(rwa: Raw, coinId: string): string | null {
  const token = (Array.isArray(rwa.tokens) ? rwa.tokens : []).find((t: unknown) => raw(t).id === coinId);
  const id = raw(raw(token).issuer_details).id;
  return typeof id === "string" && SLUG_ID.test(id) ? id : null;
}

/**
 * The market data of one brand for the brand page, beyond `/api/brand/{id}`. Owndex buys the version that gives the most for
 * the amount, so the page needs the note, the issuer and the price impact of each version that can trade.
 * An id that is not a lower-case slug throws INVALID_INPUT and an unknown id NOT_FOUND, before any request for it.
 * CoinGecko reads per page view:
 * - `/rwas/{id}` with the 7 day sparkline, the 1 year `market_chart` and `tokens/multi` with its top pools: the same URLs as
 *   `/api/brand/{id}`, so they cost no new request within their 60 seconds;
 * - `/rwas/{id}/tickers?depth=true`, 1 request cached 5 minutes per brand;
 * - `/onchain/networks/solana/tokens/{mint}/info`, 1 request per listed version (at most 3), cached 24 hours per mint;
 * - `/onchain/networks/solana/tokens/{mint}/holders_chart?days=max`, 1 request per listed version with a pool (at most 3),
 *   cached 6 hours per mint, because the points are weekly;
 * - `/rwas/issuers/{id}`, 1 request per issuer of a listed version (at most 3), cached 24 hours: the same URL that the mint
 *   index reads, so it is often cached already.
 * Thus a page view costs at most 10 new requests, and none once each is cached. A failed secondary read gives null for its
 * part. A BUSY answer of the CoinGecko budget fails the call.
 */
export async function getMarket(id: string, deps: { fetch?: Fetch; loadRwaList?: typeof loadRwaEntries } = {}): Promise<MarketView> {
  if (!SLUG_ID.test(id)) throw new AppError("INVALID_INPUT", "id must be 1 to 100 characters: a-z, 0-9 and -");
  const { rwa, chartBody, onchain, versions } = await loadBrandSources(id, { fetch: deps.fetch, loadRwaList: deps.loadRwaList ?? loadRwaEntries });
  const pooled = versions.filter((v) => v.reserveUsd > 0);
  const listed = pooled.length > 0 ? pooled.slice(0, MAX_VERSIONS) : versions.slice(0, 1);
  const counted = pooled.length > 0 ? listed : [];
  const read = (path: string, params: Record<string, string | number | boolean>, ttlMs: number) => secondary(path, params, ttlMs, deps.fetch);
  const [tickers, charts, infos, issuers] = await Promise.all([
    read(`/rwas/${id}/tickers`, { depth: true }, TICKERS_TTL_MS),
    Promise.all(counted.map((v) => read(`/onchain/networks/solana/tokens/${v.mint}/holders_chart`, { days: "max" }, HOLDERS_TTL_MS))),
    Promise.all(listed.map((v) => read(`/onchain/networks/solana/tokens/${v.mint}/info`, {}, INFO_TTL_MS))),
    Promise.all(listed.map((v) => issuerIdOf(rwa, v.coinId)).map((issuerId) => (issuerId ? read(`/rwas/issuers/${issuerId}`, {}, ISSUER_TTL_MS) : null))),
  ]);
  const holders = holdersTotal(counted.map((_, i) => ({ info: infos[i], chart: charts[i] })));
  return {
    id,
    versions: listed.map((v, i) => ({ mint: v.mint, holding: holdingOf(infos[i], v), issuer: issuerOf(issuers[i]), impact: impactOf(tickers, v.mint) })),
    price: priceContext(rwa, toChart(chartBody)),
    adoption: { marketCap: seriesOf(toChart(chartBody, "tokenized_market_caps")), holders },
    activity: activityOf(onchain, versions.map((v) => v.mint)),
    attribution: ATTRIBUTION,
  };
}
