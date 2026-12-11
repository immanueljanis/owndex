import { AppError } from "./http.ts";
import { cached } from "./cache.ts";
import { cgGet, type Fetch } from "./cg.ts";
import { DAY_MS } from "./parse.ts";

export type RwaEntry = { id: string; symbol: string; name: string; assetType: "stock" | "etf" };

type RawEntry = { id?: unknown; symbol?: unknown; name?: unknown; asset_type?: unknown } | null;

const LIST_TTL_MS = DAY_MS;
const LIST_RETRY_MS = 10 * 1000;
const STOP_WORDS = new Set(
  "the inc incorporated corp corporation company co plc ltd limited group holdings sa ag nv".split(" "),
);

function fold(s: string): string {
  return s
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/**
 * Reduces a company name to its matching form: lower case, `&` as `and`,
 * punctuation as spaces, legal words such as `inc` and `company` removed, spaces collapsed.
 * The result is empty when the name holds only legal words.
 */
export function normalizeName(s: string): string {
  return fold(s)
    .split(" ")
    .filter((word) => word && !STOP_WORDS.has(word))
    .join(" ");
}

function toEntries(body: unknown): RwaEntry[] {
  const entries: RwaEntry[] = [];
  for (const e of (Array.isArray(body) ? body : []) as RawEntry[]) {
    const type = e?.asset_type;
    if ((type === "stock" || type === "etf") && typeof e?.id === "string" && typeof e.symbol === "string" && typeof e.name === "string") {
      entries.push({ id: e.id, symbol: e.symbol.toUpperCase(), name: e.name, assetType: type });
    }
  }
  return entries;
}

/**
 * Loads the CoinGecko RWA list and keeps stocks and ETFs, with upper-case symbols.
 * The filtered list is cached for 24 hours.
 * An empty or malformed answer throws UPSTREAM_ERROR and is not cached.
 * The raw answer, a failure included, is kept for 10 seconds by `cgGet`. Every route loads this list first, so during a CoinGecko
 * outage the routes send one list request per 10 seconds, not one per request, and do not use up the daily CoinGecko budget.
 */
export function loadRwaList(deps: { fetch?: Fetch } = {}): Promise<RwaEntry[]> {
  return cached("rwa:list", LIST_TTL_MS, async () => {
    const entries = toEntries(await cgGet<unknown>("/rwas/list", {}, { fetch: deps.fetch, ttlMs: LIST_RETRY_MS }));
    if (entries.length === 0) throw new AppError("UPSTREAM_ERROR", "CoinGecko list response invalid");
    return entries;
  });
}

function rank(a: RwaEntry, b: RwaEntry): number {
  const dots = Number(a.symbol.includes(".")) - Number(b.symbol.includes("."));
  if (dots) return dots;
  if (a.name.length !== b.name.length) return a.name.length - b.name.length;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function best(entries: RwaEntry[]): RwaEntry | null {
  return [...entries].sort(rank)[0] ?? null;
}

function matchTicker(list: RwaEntry[], ticker: string): RwaEntry | null {
  const symbol = ticker.split(":").pop()?.trim().toUpperCase();
  return symbol ? best(list.filter((e) => e.symbol === symbol)) : null;
}

function matchName(list: RwaEntry[], name: string): RwaEntry | null {
  const wanted = normalizeName(name);
  if (!wanted) return null;
  return (
    best(list.filter((e) => normalizeName(e.name) === wanted)) ??
    best(list.filter((e) => normalizeName(e.name).startsWith(`${wanted} `)))
  );
}

/**
 * Finds the tokenized stock or ETF of a detected brand, or null.
 * Order: ticker (an exchange prefix such as `NASDAQ:` is dropped), then parent company, then name.
 * For each name an exact normalized match wins over a prefix match.
 * A prefix match must end at a word boundary: `Meta` matches `Meta Platforms` but not `Metalla Royalty`.
 * Ties go to a symbol without a dot, then the shorter name, then the lower id.
 */
export function matchBrand(
  list: RwaEntry[],
  q: { ticker?: string | null; name?: string | null; parentCompany?: string | null },
): RwaEntry | null {
  const byTicker = q.ticker ? matchTicker(list, q.ticker) : null;
  if (byTicker) return byTicker;
  for (const name of [q.parentCompany, q.name]) {
    const hit = name ? matchName(list, name) : null;
    if (hit) return hit;
  }
  return null;
}

/**
 * Searches the list for a typed query, for the search box.
 * Tier 0 is an exact symbol or name, tier 1 a prefix of either, tier 2 a name that contains the text.
 * Within a tier the order is the same as in `matchBrand`. An empty query returns no result.
 */
export function searchRwa(list: RwaEntry[], query: string, limit = 8): RwaEntry[] {
  const text = fold(query);
  const symbolText = query.trim().toLowerCase();
  if (!text) return [];
  const scored: { entry: RwaEntry; tier: number }[] = [];
  for (const entry of list) {
    const name = fold(entry.name);
    const symbol = entry.symbol.toLowerCase();
    let tier = -1;
    if (symbol === symbolText || name === text) tier = 0;
    else if (symbol.startsWith(symbolText) || name.startsWith(text)) tier = 1;
    else if (name.includes(text)) tier = 2;
    if (tier >= 0) scored.push({ entry, tier });
  }
  return scored
    .sort((a, b) => a.tier - b.tier || rank(a.entry, b.entry))
    .slice(0, limit)
    .map((s) => s.entry);
}
