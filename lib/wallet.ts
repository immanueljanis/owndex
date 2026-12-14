import { AppError } from "./http.ts";
import { cached } from "./cache.ts";
import { ATTRIBUTION, cgGet, type Fetch } from "./cg.ts";
import { MIN_USD, USDC_MINT } from "./jupiter.ts";
import { loadMintIndex } from "./mint-index.ts";
import { isRawAmount, isSolanaAddress, mapLimited, toNumber } from "./parse.ts";
import { getMintInfo as readMintInfo } from "./solana.ts";

/**
 * One tokenized stock that a wallet holds.
 * `uiAmount` is the `balance` field of the CoinGecko balances row. It counts tokens (`rawAmount` / 10^`decimals`), not shares,
 * because a token of a scaled UI mint stands for `uiMultiplier` shares.
 * `rawAmount` is the `balance_raw` field, the whole number of the smallest token units, as text. It is a snapshot of the CoinGecko
 * indexer, up to 30 seconds old (the cache time) plus the lag of the indexer, not the live balance. A client that needs an exact
 * "Sell 100%" reads the balance of the token account from its wallet RPC. `decimals` is the `decimals` field of the row.
 * `shares` is `rawAmount` / 10^(decimals of the mint) times the scaled UI multiplier of the mint, the number of shares the position is worth.
 * It does not come from the float `balance` of CoinGecko. It is null when the mint read fails or the decimals of the mint differ from `decimals`,
 * so a client must not use it for a sell.
 * `valueUsd` is the `value_usd` field, and it is null when CoinGecko cannot price the token.
 * `pnlUsd` is the `unrealized_pnl_usd` field of the PnL row of the same mint, the gain or loss on the position the wallet still holds.
 * It is null when the PnL call fails or has no unrealized value for the mint.
 * A holding has no image: the client gets the image of a holding from `/api/brand/[rwaId]`, the one source of images.
 * `brand` is `name` without the issuer words (`brandName`) and `ticker` is `symbol` without the issuer suffix (`tickerOf`).
 * `sellOptions` are the parts of the holding that a user can sell (`sellOptions`).
 */
export type Holding = {
  mint: string;
  rwaId: string | null;
  coinId: string;
  symbol: string;
  name: string;
  brand: string;
  ticker: string;
  uiAmount: number;
  rawAmount: string;
  decimals: number;
  shares: number | null;
  valueUsd: number | null;
  pnlUsd: number | null;
  sellOptions: SellOption[];
};

/**
 * One part of a holding that a user can sell. `fraction` is 0.25, 0.5 or 1 of the holding. `valueUsd` and `shares` are that part of
 * the value and the shares of the holding, and each is null when the holding has no price or no known share count.
 * `tooSmall` is true for a part under `MIN_USD` (1 USD) that is not the whole holding: the user must sell all of it instead.
 */
export type SellOption = { fraction: number; valueUsd: number | null; shares: number | null; tooSmall: boolean };

/**
 * `totalUsd` sums the priced stock holdings only. USDC, SOL and other tokens are not in it.
 * `usdc` is the balance of the USDC mint in whole USDC, or 0 when the wallet holds none.
 */
export type WalletView = {
  address: string;
  holdings: Holding[];
  totalUsd: number;
  usdc: number;
  attribution: typeof ATTRIBUTION;
};

const WALLET_TTL_MS = 30 * 1000;
const PNL_PAGE_SIZE = 300;
const MAX_DECIMALS = 255;
const MINT_READ_CONCURRENCY = 4;
const MINT_READ_FAILED_LOG = "wallet: mint read failed, shares unknown";
const DROPPED_ROWS_LOG = (count: number) => `wallet: dropped ${count} stock balance rows with a bad raw amount or decimals`;
const DECIMALS_MISMATCH_LOG = "wallet: mint decimals differ from CoinGecko, shares unknown";
const SELL_FRACTIONS = [0.25, 0.5, 1] as const;

type WalletDeps = { fetch?: Fetch; getMintInfo?: typeof readMintInfo };

/** The sell options of a holding: a quarter, a half and all of it, in that order. See {@link SellOption}. */
export function sellOptions(holding: Pick<Holding, "valueUsd" | "shares">): SellOption[] {
  return SELL_FRACTIONS.map((fraction) => {
    const valueUsd = holding.valueUsd === null ? null : holding.valueUsd * fraction;
    const shares = holding.shares === null ? null : holding.shares * fraction;
    return { fraction, valueUsd, shares, tooSmall: fraction < 1 && valueUsd !== null && valueUsd < MIN_USD };
  });
}

/** Removes the issuer label from a token name: `Tesla xStock` gives `Tesla`, `Starbucks (Ondo Tokenized Stock)` gives `Starbucks`. */
export function brandName(tokenName: string): string {
  return tokenName
    .trim()
    .replace(/\s*\([^)]*\)$/, "")
    .replace(/\s+(?:[xrb]Stock|Tokenized Stock|Token)$/i, "")
    .trim();
}

/**
 * The ticker of a held token without its issuer suffix, in capitals. The token name says which suffix to cut:
 * `TSLAX` of `Tesla xStock` gives `TSLA`, and `SBUXON` of `Starbucks (Ondo Tokenized Stock)` gives `SBUX`.
 */
export function tickerOf(tokenSymbol: string, tokenName: string): string {
  const upper = tokenSymbol.toUpperCase();
  const letter = /\s([xrb])Stock$/i.exec(tokenName.trim())?.[1]?.toUpperCase();
  if (letter && upper.length > 1 && upper.endsWith(letter)) return upper.slice(0, -1);
  if (/\(Ondo\b/i.test(tokenName) && upper.length > 2 && upper.endsWith("ON")) return upper.slice(0, -2);
  return upper;
}

function listOf(body: any, name: "balances" | "token_stats"): any[] | null {
  const list = body?.data?.attributes?.[name];
  return Array.isArray(list) ? list : null;
}

async function loadUnrealizedPnl(address: string, doFetch?: Fetch): Promise<Map<string, number>> {
  const unrealized = new Map<string, number>();
  try {
    const body = await cgGet<unknown>(
      `/onchain/wallets/${address}/pnl`,
      { networks: "solana", per_page: PNL_PAGE_SIZE },
      { fetch: doFetch },
    );
    for (const stat of listOf(body, "token_stats") ?? []) {
      const pnl = toNumber(stat?.unrealized_pnl_usd);
      if (typeof stat?.address === "string" && pnl !== null) unrealized.set(stat.address, pnl);
    }
  } catch (err) {
    if (!(err instanceof AppError)) throw err;
  }
  return unrealized;
}

function toDecimals(value: unknown): number | null {
  const n = toNumber(value);
  return n !== null && Number.isInteger(n) && n >= 0 && n <= MAX_DECIMALS ? n : null;
}

async function loadShares(row: { mint: string; rawAmount: string; decimals: number }, read: typeof readMintInfo): Promise<number | null> {
  try {
    const info = await read(row.mint);
    if (info.decimals !== row.decimals) {
      console.error(DECIMALS_MISMATCH_LOG);
      return null;
    }
    return (Number(row.rawAmount) / 10 ** info.decimals) * info.uiMultiplier;
  } catch (err) {
    if (err instanceof AppError) {
      console.error(MINT_READ_FAILED_LOG);
      return null;
    }
    throw err;
  }
}

async function loadWallet(address: string, deps: WalletDeps): Promise<WalletView> {
  const doFetch = deps.fetch;
  const [body, unrealized, index] = await Promise.all([
    cgGet<unknown>(`/onchain/wallets/${address}/balances`, { networks: "solana" }, { fetch: doFetch }),
    loadUnrealizedPnl(address, doFetch),
    loadMintIndex({ fetch: doFetch }),
  ]);
  const balances = listOf(body, "balances");
  if (balances === null) throw new AppError("UPSTREAM_ERROR", "CoinGecko wallet response invalid");
  const rows: Array<Omit<Holding, "shares" | "sellOptions">> = [];
  let usdc = 0;
  let dropped = 0;
  for (const row of balances) {
    const uiAmount = toNumber(row?.balance) ?? 0;
    if (row?.address === USDC_MINT) {
      usdc = uiAmount;
      continue;
    }
    const info = index.get(row?.address);
    if (!info || uiAmount <= 0) continue;
    const decimals = toDecimals(row.decimals);
    if (!isRawAmount(row.balance_raw) || decimals === null) {
      dropped++;
      continue;
    }
    rows.push({
      mint: info.mint,
      rwaId: info.rwaId,
      coinId: info.coinId,
      symbol: info.symbol,
      name: info.name,
      brand: brandName(info.name),
      ticker: tickerOf(info.symbol, info.name),
      uiAmount,
      rawAmount: row.balance_raw,
      decimals,
      valueUsd: toNumber(row.value_usd),
      pnlUsd: unrealized.get(info.mint) ?? null,
    });
  }
  if (dropped > 0) console.error(DROPPED_ROWS_LOG(dropped));
  const read = deps.getMintInfo ?? readMintInfo;
  const holdings: Holding[] = await mapLimited(rows, MINT_READ_CONCURRENCY, async (row) => {
    const shares = await loadShares(row, read);
    return { ...row, shares, sellOptions: sellOptions({ valueUsd: row.valueUsd, shares }) };
  });
  holdings.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1));
  const totalUsd = holdings.reduce((sum, h) => sum + (h.valueUsd ?? 0), 0);
  return { address, holdings, totalUsd, usdc, attribution: ATTRIBUTION };
}

/**
 * Reads the tokenized stocks, the USDC balance and the PnL of one Solana wallet.
 * The address is checked with `isSolanaAddress` first, so a bad address throws INVALID_INPUT before any cache lookup or upstream call.
 * One uncached call makes 2 CoinGecko calls, balances and PnL (`networks=solana`, `per_page=300` for the PnL), plus the mint index when it has expired.
 * A holding is a balance row whose mint the mint index knows as a stock mint. Rows with a zero balance are dropped,
 * and so is a stock row whose `balance_raw` fails `isRawAmount` (digits only, from 1, no leading zero, at most the u64 maximum, the same
 * rule as the sell amount of a swap order) or whose `decimals` is not a whole number from 0 to 255. Such a drop logs one line with the count.
 * `shares` of each holding is `rawAmount` / 10^decimals times the scaled UI multiplier of `getMintInfo`, the cached mint read that the best pick also uses,
 * with the decimals of the mint. It is null when that read fails, or when the decimals of the mint differ from the decimals of the CoinGecko row (one fixed line is logged).
 * The mint reads run 4 at a time, so a wallet with many stocks cannot start a burst of RPC calls. A failed read logs one fixed line
 * for the mint, without the mint or any upstream text.
 * Name, symbol and coin id come from the mint index, and `brand` and `ticker` come from them. `sellOptions` come from the value and the shares.
 * Holdings are sorted by value, largest first, and unpriced ones come last.
 * A failed balances call, or a body without a balance list, throws UPSTREAM_ERROR.
 * A failed PnL call keeps every holding and sets each `pnlUsd` to null. It logs nothing.
 * The result is cached for 30 seconds per address. A failed load is not cached.
 * The cache only grows by addresses that reach CoinGecko, and the process-wide CoinGecko budget bounds those calls.
 */
export function getWallet(address: string, deps: WalletDeps = {}): Promise<WalletView> {
  if (!isSolanaAddress(address)) return Promise.reject(new AppError("INVALID_INPUT", "address must be a Solana address"));
  return cached(`wallet:${address}`, WALLET_TTL_MS, () => loadWallet(address, deps));
}
