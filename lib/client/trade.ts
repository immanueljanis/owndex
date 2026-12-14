import type { BestResult } from "../best.ts";
import type { SignedOrder } from "../swap.ts";
import type { Holding } from "../wallet.ts";
import { MESSAGES, type ApiError, type ApiResult } from "./api.ts";
import { amount, usdc } from "./format.ts";
import type { WalletState } from "./wallet.tsx";

export type Side = "buy" | "sell";

/** The brand of a swap, for the words of the sheet. */
export type SwapLabel = { side: Side; brand: string; symbol: string };

/** One order to place: the body of `/api/swap/order` without the wallet. `amount` is USD text for a buy and raw token units for a sell. */
export type TradeInput = SwapLabel & { mint: string; amount: string };

/**
 * A swap that the user signed and that has no known outcome yet. It is kept in the browser until execute gives a final answer,
 * so a reload sends the same `requestId` and `signedTransaction` again and never orders again.
 */
export type PendingSwap = SwapLabel & { requestId: string; signedTransaction: string; wallet: string };

/**
 * Where a trade is. `sending` counts the execute calls of one swap. `unknown` means the outcome is still not known after
 * every try: the swap stays kept, and a later resume asks again. `done` is a landed swap: `ok` is false when it landed with an error.
 */
export type TradeStep =
  | { kind: "ordering" }
  | { kind: "signing" }
  | { kind: "sending"; tries: number; swap: SwapLabel }
  | { kind: "done"; ok: boolean; signature: string; swap: SwapLabel }
  | { kind: "unknown"; swap: SwapLabel }
  | { kind: "error"; message: string };

export type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * What the trade flow needs from the page. `wallet()` returns the wallet as it is now, so the flow sees a change while it waits.
 * `store` is `localStorage`, or null when the browser has none.
 */
export type TradeDeps = {
  post<T>(path: string, body: unknown): Promise<ApiResult<T>>;
  wallet(): Pick<WalletState, "address" | "signTransaction">;
  store: Store | null;
  sleep(ms: number): Promise<void>;
  onStep(step: TradeStep): void;
};

/** The answer of `/api/swap/execute` that the client reads. `signature` is the transaction id. */
type SwapResult = { status: "Success" | "Failed"; signature: string };

export const PENDING_KEY = "owndex-swap-v1";
export const RETRY_MS = 3000;
export const MAX_TRIES = 40;

export const WALLET_CHANGED = "Your wallet changed before you approved the order. No money moved. Try again.";
export const NOT_SIGNED = "You did not approve the order in your wallet. No money moved.";
export const SIGNED_OUT = "You are signed out. Sign in, then try again. No money moved.";

const REQUEST_ID = /^[0-9A-Za-z-]{1,100}$/;

/**
 * Execute errors that end a swap for good: it did not land and will not land, so the kept swap is dropped.
 * `SWAP_PENDING` comes before the server starts the swap, so it was never sent. Every other error can hide a landing and keeps it.
 */
const FINAL: ReadonlySet<ApiError["code"]> = new Set(["ORDER_EXPIRED", "ORDER_NOT_FOUND", "TX_MISMATCH", "INVALID_INPUT", "SWAP_PENDING"]);

function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function isPending(x: unknown): x is PendingSwap {
  const p = x as PendingSwap;
  return (
    !!p &&
    typeof p.requestId === "string" &&
    REQUEST_ID.test(p.requestId) &&
    typeof p.signedTransaction === "string" &&
    typeof p.wallet === "string" &&
    (p.side === "buy" || p.side === "sell") &&
    typeof p.brand === "string" &&
    typeof p.symbol === "string"
  );
}

/** The kept swap, or null. A broken entry reads as none. */
export function readPending(store: Store | null): PendingSwap | null {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(PENDING_KEY) ?? "null");
    return isPending(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Keeps a signed swap. A full or blocked storage keeps nothing: the flow still runs, only a reload cannot resume it. */
function keep(store: Store | null, swap: PendingSwap): void {
  try {
    store?.setItem(PENDING_KEY, JSON.stringify(swap));
  } catch {}
}

function drop(store: Store | null): void {
  try {
    store?.removeItem(PENDING_KEY);
  } catch {}
}

function labelOf(swap: SwapLabel): SwapLabel {
  return { side: swap.side, brand: swap.brand, symbol: swap.symbol };
}

function isResult(x: unknown): x is SwapResult {
  const r = x as SwapResult;
  return !!r && (r.status === "Success" || r.status === "Failed") && typeof r.signature === "string" && r.signature.length > 0;
}

/**
 * Sends a kept swap to `/api/swap/execute` until it has a final answer, with the same `requestId` and signed bytes each time.
 * A result or a final error drops the kept swap. Any other answer (`OUTCOME_UNKNOWN`, `UPSTREAM_ERROR`, a non-JSON 5xx, no network)
 * waits `RETRY_MS` and asks again, `MAX_TRIES` times at most, and then ends in `unknown` with the swap still kept.
 */
async function settle(swap: PendingSwap, deps: TradeDeps): Promise<void> {
  const label = labelOf(swap);
  for (let tries = 1; tries <= MAX_TRIES; tries++) {
    deps.onStep({ kind: "sending", tries, swap: label });
    const r = await deps.post<SwapResult>("/api/swap/execute", { requestId: swap.requestId, signedTransaction: swap.signedTransaction });
    if (r.ok && isResult(r.data)) {
      drop(deps.store);
      deps.onStep({ kind: "done", ok: r.data.status === "Success", signature: r.data.signature, swap: label });
      return;
    }
    if (!r.ok && FINAL.has(r.error.code)) {
      drop(deps.store);
      deps.onStep({ kind: "error", message: r.error.message });
      return;
    }
    if (tries < MAX_TRIES) await deps.sleep(RETRY_MS);
  }
  deps.onStep({ kind: "unknown", swap: label });
}

/**
 * Orders, asks the wallet to sign, keeps the signed swap, then settles it. The wallet must stay the same from the order to
 * the signature: a change stops the flow before anything is kept or sent. A refused signature keeps nothing.
 */
async function place(input: TradeInput, deps: TradeDeps): Promise<void> {
  const wallet = deps.wallet().address;
  if (!wallet) {
    deps.onStep({ kind: "error", message: SIGNED_OUT });
    return;
  }
  deps.onStep({ kind: "ordering" });
  const order = await deps.post<SignedOrder>("/api/swap/order", { wallet, side: input.side, mint: input.mint, amount: input.amount });
  if (!order.ok) {
    deps.onStep({ kind: "error", message: order.error.message });
    return;
  }
  if (deps.wallet().address !== wallet) {
    deps.onStep({ kind: "error", message: WALLET_CHANGED });
    return;
  }
  deps.onStep({ kind: "signing" });
  let signed: Uint8Array;
  try {
    signed = await deps.wallet().signTransaction(fromBase64(order.data.transaction));
  } catch {
    deps.onStep({ kind: "error", message: NOT_SIGNED });
    return;
  }
  if (deps.wallet().address !== wallet) {
    deps.onStep({ kind: "error", message: WALLET_CHANGED });
    return;
  }
  const swap: PendingSwap = { ...labelOf(input), requestId: order.data.requestId, signedTransaction: toBase64(signed), wallet };
  keep(deps.store, swap);
  await settle(swap, deps);
}

/**
 * The trade flow of one page. Only one run at a time: a call while a run is going does nothing, so a double tap sends one order.
 * `start` settles a kept swap first and never orders while one is kept. `resume` settles a kept swap, as after a reload.
 * Each returns false when it did not run.
 */
export function createTrader(deps: TradeDeps): { start(input: TradeInput): Promise<boolean>; resume(): Promise<boolean>; busy(): boolean } {
  let running = false;
  const guarded = async (run: () => Promise<void>): Promise<boolean> => {
    if (running) return false;
    running = true;
    try {
      await run();
    } catch {
      deps.onStep({ kind: "error", message: MESSAGES.INTERNAL });
    } finally {
      running = false;
    }
    return true;
  };
  return {
    start: (input) =>
      guarded(() => {
        const kept = readPending(deps.store);
        return kept ? settle(kept, deps) : place(input, deps);
      }),
    resume: () =>
      guarded(async () => {
        const kept = readPending(deps.store);
        if (kept) await settle(kept, deps);
      }),
    busy: () => running,
  };
}

/** `localStorage`, or null when the browser has none or blocks it. */
export function browserStore(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/**
 * The raw token units of `fraction` of a holding, for a sell order: all of `rawAmount` for 1, else the part rounded down.
 * Null when the part is zero or the input is not a whole amount and a fraction in (0, 1].
 */
export function sellAmount(rawAmount: string, fraction: number): string | null {
  if (!/^[1-9]\d*$/.test(rawAmount) || !(fraction > 0 && fraction <= 1)) return null;
  if (fraction === 1) return rawAmount;
  const part = (BigInt(rawAmount) * BigInt(Math.round(fraction * 10000))) / 10000n;
  return part > 0n ? part.toString() : null;
}

/** An order the user is about to confirm. `rows` are the lines of the confirm sheet, the USDC line first. */
export type TradePlan = TradeInput & { rows: Array<[label: string, value: string]> };

type Brand = { name: string; symbol: string };

/** The buy of `usd`, the checked decimal text of the amount box, with the best pick of `best`, or null when no version has a price for it. */
export function buyPlan(usd: string, best: BestResult, brand: Brand): TradePlan | null {
  if (!best.best) return null;
  return {
    side: "buy",
    brand: brand.name,
    symbol: brand.symbol,
    mint: best.best.mint,
    amount: usd,
    rows: [
      ["You pay", usdc(Number(usd))],
      ["You get about", `${amount(best.best.shares)} ${brand.symbol}`],
    ],
  };
}

/** The sale of `fraction` of `holding`, or null when that part has no whole token unit. */
export function sellPlan(fraction: number, holding: Holding, brand: Brand): TradePlan | null {
  const units = sellAmount(holding.rawAmount, fraction);
  if (!units) return null;
  const option = holding.sellOptions.find((o) => o.fraction === fraction);
  const shares = option?.shares ?? null;
  return {
    side: "sell",
    brand: brand.name,
    symbol: brand.symbol,
    mint: holding.mint,
    amount: units,
    rows: [
      ["You get about", usdc(option?.valueUsd ?? null)],
      ["You sell", shares !== null ? `${amount(shares)} ${brand.symbol}` : `${Math.round(fraction * 100)}% of your ${brand.symbol}`],
    ],
  };
}
