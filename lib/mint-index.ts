import { AppError } from "./http.ts";
import { cached } from "./cache.ts";
import { cgGet, type Fetch } from "./cg.ts";
import { DAY_MS, SLUG_ID, isSolanaAddress } from "./parse.ts";
import { loadRwaList, matchBrand, type RwaEntry } from "./rwa.ts";

export type MintInfo = {
  mint: string;
  coinId: string;
  symbol: string;
  name: string;
  issuerId: string;
  issuerName: string;
  rwaId: string | null;
};

type Issuer = { id: string; name: string };

const INDEX_TTL_MS = DAY_MS;
const ISSUER_TTL_MS = DAY_MS;
const PARTIAL_INDEX_TTL_MS = 10 * 60 * 1000;
const CONCURRENCY = 4;

/**
 * Removes the issuer label from a token name, to leave the brand name.
 * A trailing parenthesized part goes first, then one trailing `xStock`, `rStock`, `bStock`, `Tokenized Stock` or `Token`.
 * `Starbucks (Ondo Tokenized Stock)` gives `Starbucks`, `3M xStock` gives `3M`.
 */
export function stripIssuerWords(tokenName: string): string {
  return tokenName
    .trim()
    .replace(/\s*\([^)]*\)$/, "")
    .replace(/\s+(?:[xrb]Stock|Tokenized Stock|Token)$/i, "")
    .trim();
}

function toIssuers(body: unknown): Issuer[] {
  const issuers: Issuer[] = [];
  for (const e of Array.isArray(body) ? body : []) {
    if (typeof e?.id === "string" && SLUG_ID.test(e.id)) {
      issuers.push({ id: e.id, name: typeof e.name === "string" ? e.name : e.id });
    }
  }
  return issuers;
}

async function mapLimited<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function addTokens(index: Map<string, MintInfo>, issuer: Issuer, body: any, rwaList: RwaEntry[]): void {
  const issuerName = typeof body?.name === "string" && body.name ? body.name : issuer.name;
  for (const t of Array.isArray(body?.tokens) ? body.tokens : []) {
    const mint = t?.platforms?.solana;
    if (typeof mint !== "string" || !isSolanaAddress(mint) || index.has(mint)) continue;
    if (typeof t.id !== "string" || typeof t.symbol !== "string" || typeof t.name !== "string") continue;
    index.set(mint, {
      mint,
      coinId: t.id,
      symbol: t.symbol.toUpperCase(),
      name: t.name,
      issuerId: issuer.id,
      issuerName,
      rwaId: matchBrand(rwaList, { name: stripIssuerWords(t.name) })?.id ?? null,
    });
  }
}

let lastComplete: Map<string, MintInfo> | null = null;

/**
 * Forgets the last complete index that `loadMintIndex` keeps for a failed rebuild. A test calls it next to `clearCache`.
 */
export function clearMintIndex(): void {
  lastComplete = null;
}

async function buildIndex(deps: { fetch?: Fetch }): Promise<{ index: Map<string, MintInfo>; partial: boolean }> {
  const [issuerBody, rwaList] = await Promise.all([
    cgGet<unknown>("/rwas/issuers/list", {}, { fetch: deps.fetch }),
    loadRwaList(deps),
  ]);
  const issuers = toIssuers(issuerBody);
  const bodies = await mapLimited(issuers, CONCURRENCY, async (issuer) => {
    try {
      return await cgGet<unknown>(`/rwas/issuers/${issuer.id}`, {}, { fetch: deps.fetch, ttlMs: ISSUER_TTL_MS });
    } catch (err) {
      if (err instanceof AppError && err.code !== "BUSY") return null;
      throw err;
    }
  });
  const index = new Map<string, MintInfo>();
  issuers.forEach((issuer, i) => addTokens(index, issuer, bodies[i], rwaList));
  if (index.size === 0) throw new AppError("UPSTREAM_ERROR", "CoinGecko issuer lists held no Solana mint");
  return { index, partial: bodies.includes(null) };
}

/**
 * Builds the index of every Solana mint of a tokenized stock, from every RWA issuer, keyed by mint.
 * It reads the issuer list, then each issuer with 4 requests at a time.
 * The token entries carry no RWA id, so `rwaId` comes from matching the token name without its issuer words.
 * An issuer id that is not a plain lower-case slug is skipped, because it goes into a request path.
 * An issuer whose request fails is skipped, so one bad issuer does not hide the other mints.
 * A BUSY answer of the CoinGecko budget is the exception: it is rethrown and the build fails, because an index that lacks
 * the issuers that the budget refused would look like a real one. The same holds for any error that is not an AppError.
 * Each issuer body is cached for 24 hours by `cgGet`, so a rebuild after a failed issuer or a BUSY fetches only the issuers it lacks.
 * An index with no mint throws UPSTREAM_ERROR and is not cached, so a total outage does not stick for 24 hours.
 * When two issuers list one mint, the issuer first in the issuer list wins.
 * A complete index is cached for 24 hours.
 * An index built while at least one issuer request failed is cached for 10 minutes only,
 * so a short outage of one issuer does not hide its mints for a day.
 * The last complete index is kept in memory. When a rebuild fails for any reason, a BUSY answer or an outage included, and a complete
 * index exists, that index is returned and cached for 10 minutes, and the failure is logged as one fixed line with its error code.
 * So buy and sell keep working through a short CoinGecko failure at the moment the 24 hours end. With no complete index the failure is thrown.
 */
export async function loadMintIndex(deps: { fetch?: Fetch } = {}): Promise<Map<string, MintInfo>> {
  const { index } = await cached("mint:index", (r) => (r.partial ? PARTIAL_INDEX_TTL_MS : INDEX_TTL_MS), async () => {
    try {
      const built = await buildIndex(deps);
      if (!built.partial) lastComplete = built.index;
      return built;
    } catch (err) {
      if (lastComplete === null) throw err;
      console.error(`mint index: rebuild failed (${err instanceof AppError ? err.code : "unknown"}), serving the last complete index`);
      return { index: lastComplete, partial: true };
    }
  });
  return index;
}

/**
 * Tells whether a mint belongs to a tokenized stock of any issuer.
 * It is false for USDC, for any other token and for text that is not a mint.
 */
export async function isStockMint(mint: string, deps: { fetch?: Fetch } = {}): Promise<boolean> {
  return (await loadMintIndex(deps)).has(mint);
}
