import { AppError } from "./http.ts";
import { cached } from "./cache.ts";
import { ATTRIBUTION, cgGet, type Fetch } from "./cg.ts";
import { toNumber } from "./brand.ts";
import { USDC_MINT } from "./jupiter.ts";
import { loadMintIndex } from "./mint-index.ts";
import { isValidAddress } from "./solana.ts";

/**
 * One tokenized stock that a wallet holds.
 * `uiAmount` is the `balance` field of the CoinGecko balances row, the amount in whole tokens.
 * `valueUsd` is the `value_usd` field, and it is null when CoinGecko cannot price the token.
 * `pnlUsd` is the `unrealized_pnl_usd` field of the PnL row of the same mint, the gain or loss on the position the wallet still holds.
 * It is null when the PnL call fails or has no unrealized value for the mint.
 * A holding has no image: the client gets the image of a holding from `/api/brand/[rwaId]`, the one source of images.
 */
export type Holding = {
  mint: string;
  rwaId: string | null;
  coinId: string;
  symbol: string;
  name: string;
  uiAmount: number;
  valueUsd: number | null;
  pnlUsd: number | null;
};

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

async function loadWallet(address: string, doFetch?: Fetch): Promise<WalletView> {
  const [body, unrealized, index] = await Promise.all([
    cgGet<unknown>(`/onchain/wallets/${address}/balances`, { networks: "solana" }, { fetch: doFetch }),
    loadUnrealizedPnl(address, doFetch),
    loadMintIndex({ fetch: doFetch }),
  ]);
  const balances = listOf(body, "balances");
  if (balances === null) throw new AppError("UPSTREAM_ERROR", "CoinGecko wallet response invalid");
  const holdings: Holding[] = [];
  let usdc = 0;
  for (const row of balances) {
    const uiAmount = toNumber(row?.balance) ?? 0;
    if (row?.address === USDC_MINT) {
      usdc = uiAmount;
      continue;
    }
    const info = index.get(row?.address);
    if (!info || uiAmount <= 0) continue;
    holdings.push({
      mint: info.mint,
      rwaId: info.rwaId,
      coinId: info.coinId,
      symbol: info.symbol,
      name: info.name,
      uiAmount,
      valueUsd: toNumber(row.value_usd),
      pnlUsd: unrealized.get(info.mint) ?? null,
    });
  }
  holdings.sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1));
  const totalUsd = holdings.reduce((sum, h) => sum + (h.valueUsd ?? 0), 0);
  return { address, holdings, totalUsd, usdc, attribution: ATTRIBUTION };
}

/**
 * Reads the tokenized stocks, the USDC balance and the PnL of one Solana wallet.
 * The address is checked with `isValidAddress` first, so a bad address throws INVALID_INPUT before any cache lookup or upstream call.
 * One uncached call makes 2 CoinGecko calls, balances and PnL (`networks=solana`, `per_page=300` for the PnL), plus the mint index when it has expired.
 * A holding is a balance row whose mint the mint index knows as a stock mint. Rows with a zero balance are dropped.
 * Name, symbol and coin id come from the mint index. Holdings are sorted by value, largest first, and unpriced ones come last.
 * A failed balances call, or a body without a balance list, throws UPSTREAM_ERROR.
 * A failed PnL call keeps every holding and sets each `pnlUsd` to null. It logs nothing.
 * The result is cached for 30 seconds per address. A failed load is not cached.
 * The cache only grows by addresses that reach CoinGecko, and the process-wide CoinGecko budget bounds those calls.
 */
export function getWallet(address: string, deps: { fetch?: Fetch } = {}): Promise<WalletView> {
  if (!isValidAddress(address)) return Promise.reject(new AppError("INVALID_INPUT", "address must be a Solana address"));
  return cached(`wallet:${address}`, WALLET_TTL_MS, () => loadWallet(address, deps.fetch));
}
