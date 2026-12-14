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
 * Where a trade is. `sending` counts the execute calls of one swap. `unknown` means the outcome is still not known: the swap
 * stays kept, and a later resume asks again. `done` is a landed swap: `ok` is false when it landed with an error. `ended` is an
 * execute answer that ends the swap for good without a result, with the words for it. `error` is a stop before anything was sent.
 */
export type TradeStep =
  | { kind: "ordering" }
  | { kind: "signing" }
  | { kind: "sending"; tries: number; swap: SwapLabel }
  | { kind: "done"; ok: boolean; signature: string; swap: SwapLabel }
  | { kind: "unknown"; swap: SwapLabel }
  | { kind: "ended"; message: string; swap: SwapLabel }
  | { kind: "error"; message: string };

export type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * What the trade flow needs from the page. `wallet()` returns the wallet as it is now, so the flow sees a change while it waits.
 * `store` is `localStorage`, or null when the browser has none. `post` must stop its request when `signal` aborts.
 * `timeout(ms)` is a signal that aborts after `ms`, as `AbortSignal.timeout`. `sleep` must end early when `signal` aborts.
 */
export type TradeDeps = {
  post<T>(path: string, body: unknown, signal: AbortSignal): Promise<ApiResult<T>>;
  wallet(): Pick<WalletState, "address" | "signTransaction">;
  store: Store | null;
  timeout(ms: number): AbortSignal;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  onStep(step: TradeStep): void;
};

/** The deps of one run, with the signal that `stop` aborts. Its `onStep` says nothing after the stop. */
type Run = TradeDeps & { signal: AbortSignal };

/** The answer of `/api/swap/execute` that the client reads. `signature` is the transaction id. */
type SwapResult = { status: "Success" | "Failed"; signature: string };

export const PENDING_KEY = "owndex-swap-v1";
export const RETRY_MS = 3000;
export const MAX_TRIES = 40;
/** The longest wait for `/api/swap/order`. */
export const ORDER_TIMEOUT_MS = 20000;
/** The longest wait for `/api/swap/execute`. The server waits up to 40 s for Jupiter, so a shorter wait would cut a good answer. */
export const EXECUTE_TIMEOUT_MS = 50000;

export const WALLET_CHANGED = "Your wallet changed before you approved the order. No money moved. Try again.";
export const NOT_SIGNED = "Your wallet did not sign. No money moved.";
export const SIGNED_OUT = "You are signed out. Sign in, then try again. No money moved.";
export const UNFINISHED = "We could not finish this order. Check your wallet before you buy or sell again.";
export const NOT_SENT = "Another order from your wallet is still running, so we did not send this one. No money moved.";

const REQUEST_ID = /^[0-9A-Za-z-]{1,100}$/;

/**
 * Execute errors that end a swap for good, with the words to show: the kept swap is dropped and the loop stops.
 * Only `ORDER_EXPIRED` (the blockhash expired and the transaction did not land) and `SWAP_PENDING` (the server refused before it
 * sent the swap) prove that no money moved. `TX_MISMATCH`, `ORDER_NOT_FOUND` and `INVALID_INPUT` describe the bytes of this call
 * only, so their words make no claim about the money.
 */
const FINAL: Partial<Record<ApiError["code"], string>> = {
  ORDER_EXPIRED: MESSAGES.ORDER_EXPIRED,
  SWAP_PENDING: NOT_SENT,
  ORDER_NOT_FOUND: UNFINISHED,
  TX_MISMATCH: UNFINISHED,
  INVALID_INPUT: UNFINISHED,
};

/** Execute errors that a retry in a few seconds cannot fix. The loop stops and keeps the swap, so a later resume asks again. */
const STOP: ReadonlySet<ApiError["code"]> = new Set(["FORBIDDEN", "CONFIG_MISSING"]);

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

/** The signal of one request: it aborts when the run stops or after `ms`. A browser without `AbortSignal.any` gets the timeout only. */
function requestSignal(run: Run, ms: number): AbortSignal {
  const timeout = run.timeout(ms);
  return typeof AbortSignal.any === "function" ? AbortSignal.any([run.signal, timeout]) : timeout;
}

/**
 * Sends a kept swap to `/api/swap/execute` until it has a final answer, with the same `requestId` and signed bytes each time.
 * A result or a `FINAL` error drops the kept swap. A `STOP` error ends in `unknown` at once and keeps it. Any other answer
 * (`OUTCOME_UNKNOWN`, `UPSTREAM_ERROR`, a non-JSON 5xx, no network, a request that timed out) waits `RETRY_MS` and asks again,
 * `MAX_TRIES` times at most, and then ends in `unknown` with the swap still kept. A stop ends the loop with the swap kept.
 */
async function settle(swap: PendingSwap, run: Run): Promise<void> {
  const label = labelOf(swap);
  for (let tries = 1; tries <= MAX_TRIES; tries++) {
    run.onStep({ kind: "sending", tries, swap: label });
    const body = { requestId: swap.requestId, signedTransaction: swap.signedTransaction };
    const r = await run.post<SwapResult>("/api/swap/execute", body, requestSignal(run, EXECUTE_TIMEOUT_MS));
    if (run.signal.aborted) return;
    if (r.ok && isResult(r.data)) {
      drop(run.store);
      run.onStep({ kind: "done", ok: r.data.status === "Success", signature: r.data.signature, swap: label });
      return;
    }
    const final = r.ok ? undefined : FINAL[r.error.code];
    if (final) {
      drop(run.store);
      run.onStep({ kind: "ended", message: final, swap: label });
      return;
    }
    if (!r.ok && STOP.has(r.error.code)) break;
    if (tries < MAX_TRIES) await run.sleep(RETRY_MS, run.signal);
    if (run.signal.aborted) return;
  }
  run.onStep({ kind: "unknown", swap: label });
}

/**
 * Orders, asks the wallet to sign, keeps the signed swap, then settles it. The wallet must stay the same from the order to
 * the signature: a change stops the flow before anything is kept or sent. A refused signature keeps nothing, and so does a
 * stop while the wallet signs.
 */
async function place(input: TradeInput, run: Run): Promise<void> {
  const wallet = run.wallet().address;
  if (!wallet) {
    run.onStep({ kind: "error", message: SIGNED_OUT });
    return;
  }
  run.onStep({ kind: "ordering" });
  const body = { wallet, side: input.side, mint: input.mint, amount: input.amount };
  const order = await run.post<SignedOrder>("/api/swap/order", body, requestSignal(run, ORDER_TIMEOUT_MS));
  if (run.signal.aborted) return;
  if (!order.ok) {
    run.onStep({ kind: "error", message: order.error.message });
    return;
  }
  if (run.wallet().address !== wallet) {
    run.onStep({ kind: "error", message: WALLET_CHANGED });
    return;
  }
  run.onStep({ kind: "signing" });
  let signed: Uint8Array;
  try {
    signed = await run.wallet().signTransaction(fromBase64(order.data.transaction));
  } catch {
    run.onStep({ kind: "error", message: NOT_SIGNED });
    return;
  }
  if (run.signal.aborted) return;
  if (run.wallet().address !== wallet) {
    run.onStep({ kind: "error", message: WALLET_CHANGED });
    return;
  }
  const swap: PendingSwap = { ...labelOf(input), requestId: order.data.requestId, signedTransaction: toBase64(signed), wallet };
  keep(run.store, swap);
  await settle(swap, run);
}

/**
 * The trade flow of one page. Only one run at a time: a call while a run is going does nothing, so a double tap sends one order.
 * `start` settles a kept swap first and never orders while one is kept. `resume` settles a kept swap, as after a reload.
 * Each returns false when it did not run. `stop` ends the run now: its request is aborted, it says nothing more, and a kept
 * swap stays kept for a later resume. A stopped run does not block the next one.
 */
export function createTrader(deps: TradeDeps): { start(input: TradeInput): Promise<boolean>; resume(): Promise<boolean>; stop(): void } {
  let current: AbortController | null = null;
  const guarded = async (body: (run: Run) => Promise<void>): Promise<boolean> => {
    if (current && !current.signal.aborted) return false;
    const controller = new AbortController();
    current = controller;
    const { signal } = controller;
    const run: Run = { ...deps, signal, onStep: (step) => signal.aborted || deps.onStep(step) };
    try {
      await body(run);
    } catch {
      run.onStep({ kind: "error", message: MESSAGES.INTERNAL });
    } finally {
      if (current === controller) current = null;
    }
    return true;
  };
  return {
    start: (input) =>
      guarded((run) => {
        const kept = readPending(run.store);
        return kept ? settle(kept, run) : place(input, run);
      }),
    resume: () =>
      guarded(async (run) => {
        const kept = readPending(run.store);
        if (kept) await settle(kept, run);
      }),
    stop: () => current?.abort(),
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
