import type { BestResult } from "@owndex/core/best.ts";
import type { SignedOrder } from "@owndex/core/swap.ts";
import type { Holding } from "@owndex/core/wallet.ts";
import { MESSAGES, type ApiError, type ApiResult } from "./api.ts";
import { amount, usdc } from "./format.ts";
import type { WalletState } from "./wallet.tsx";

export type Side = "buy" | "sell";

/** The brand of a swap, for the words of the sheet. */
export type SwapLabel = { side: Side; brand: string; symbol: string };

/**
 * One order to place: the body of `/api/swap/order` without the wallet. `amount` is USD text for a buy and raw token units for a sell.
 * `expectedOut` is the output in raw units that the user confirmed, or null when no fresh amount was confirmed.
 */
export type TradeInput = SwapLabel & { mint: string; amount: string; expectedOut: string | null };

/**
 * A swap that the user signed and that has no known outcome yet. It is kept in the browser until execute gives a final answer,
 * so a reload sends the same `requestId` and `signedTransaction` again and never orders again.
 */
export type PendingSwap = SwapLabel & { requestId: string; signedTransaction: string; wallet: string };

/**
 * Where a trade is. `moved` is an order whose real output `out` is more than 2% below the confirmed amount, or that had no fresh
 * confirmed amount: it was not signed, and the user must confirm `out`. `sending` counts the execute calls of one swap. `out` of
 * `sending` and `done` is the output of the order that this run placed, or null for a swap that was kept before. `unknown` means
 * the outcome is still not known: the swap stays kept, and a later resume asks again. `done` is a landed swap: `ok` is false when
 * it landed with an error. `ended` is an execute answer that ends the swap for good without a result, with the words for it.
 * `error` is a stop before anything was sent.
 */
export type TradeStep =
  | { kind: "ordering" }
  | { kind: "signing" }
  | { kind: "moved"; out: string }
  | { kind: "sending"; tries: number; swap: SwapLabel; out: string | null }
  | { kind: "done"; ok: boolean; signature: string; swap: SwapLabel; out: string | null }
  | { kind: "unknown"; swap: SwapLabel }
  | { kind: "ended"; message: string; swap: SwapLabel }
  | { kind: "error"; message: string };

export type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The part of `navigator.locks` that the flow uses. */
export type Locks = {
  request<T>(name: string, options: { ifAvailable?: boolean; signal?: AbortSignal }, callback: (lock: object | null) => Promise<T>): Promise<T>;
};

/**
 * What the trade flow needs from the page. `wallet()` returns the wallet as it is now, so the flow sees a change while it waits.
 * `store` is `localStorage`, or null when the browser has none. `locks` is `navigator.locks`, or null when the browser has none.
 * `post` must stop its request when `signal` aborts.
 * `timeout(ms)` is a signal that aborts after `ms`, as `AbortSignal.timeout`. `sleep` must end early when `signal` aborts.
 */
export type TradeDeps = {
  post<T>(path: string, body: unknown, signal: AbortSignal): Promise<ApiResult<T>>;
  wallet(): Pick<WalletState, "address" | "signTransaction">;
  store: Store | null;
  locks: Locks | null;
  timeout(ms: number): AbortSignal;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  onStep(step: TradeStep): void;
};

/** The deps of one run, with the signal that `stop` aborts. Its `onStep` says nothing after the stop. */
type Run = TradeDeps & { signal: AbortSignal };

/** The answer of `/api/swap/execute` that the client reads. `signature` is the transaction id. */
type SwapResult = { status: "Success" | "Failed"; signature: string };

/** The kept swap of a wallet lives under this key followed by the wallet address, so each wallet has its own entry. */
export const PENDING_KEY = "owndex-swap-v1:";
/** The name of the browser-wide lock: one swap flow at a time in all tabs of this site. */
export const LOCK_NAME = "owndex-swap";
const PROBE_KEY = "owndex-swap-probe";
export const RETRY_MS = 3000;
export const MAX_TRIES = 40;
/** The longest wait for `/api/swap/order`. */
export const ORDER_TIMEOUT_MS = 20000;
/** A confirmed amount older than this is not fresh: the order then stops before the signature and shows its real amount. */
export const QUOTE_TTL_MS = 20000;
/** The order goes on to the signature only when its output is at least this percent of the confirmed amount. */
const MIN_OUT_PERCENT = 98n;
/** The longest wait for `/api/swap/execute`. The server waits up to 40 s for Jupiter, so a shorter wait would cut a good answer. */
export const EXECUTE_TIMEOUT_MS = 50000;

export const WALLET_CHANGED = "Your wallet changed before you approved the order. No money moved. Try again.";
export const NOT_SIGNED = "Your wallet did not sign. No money moved.";
export const SIGNED_OUT = "You are signed out. Sign in, then try again. No money moved.";
export const BUSY_ELSEWHERE = "Another order is running in Owndex, maybe in another tab. Wait for it to finish, then try again. No money moved.";
export const MOVED = "We checked the price again. Check the new amount, then confirm again.";
export const NO_STORAGE = "This browser cannot save your order, so we did not start it. Allow site data for Owndex, then try again. No money moved.";
export const NOT_KEPT = "This browser could not save your signed order, so we did not send it. No money moved.";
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

/** The kept swap of `wallet`, or null. A broken entry, or an entry of another wallet, reads as none. */
export function readPending(store: Store | null, wallet: string | null): PendingSwap | null {
  if (!wallet) return null;
  try {
    const parsed: unknown = JSON.parse(store?.getItem(PENDING_KEY + wallet) ?? "null");
    return isPending(parsed) && parsed.wallet === wallet ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Keeps a signed swap and returns the swap that is kept now. A kept swap with another `requestId` is never overwritten: it is
 * returned instead, so the flow settles that one and never sends the new one. A full or blocked storage keeps nothing and gives null.
 */
function keep(store: Store | null, swap: PendingSwap): PendingSwap | null {
  const kept = readPending(store, swap.wallet);
  if (kept) return kept;
  try {
    store?.setItem(PENDING_KEY + swap.wallet, JSON.stringify(swap));
  } catch {}
  return readPending(store, swap.wallet);
}

/** True when `store` can write, read back and delete an entry. The flow orders only then, so a signed swap can always be kept. */
function storageWorks(store: Store | null): boolean {
  try {
    store?.setItem(PROBE_KEY, "1");
    const works = store?.getItem(PROBE_KEY) === "1";
    store?.removeItem(PROBE_KEY);
    return works;
  } catch {
    return false;
  }
}

/** Deletes the kept swap of the wallet of `swap`, but only when it is this swap: another flow may have kept a newer one. */
function drop(store: Store | null, swap: PendingSwap): void {
  try {
    if (readPending(store, swap.wallet)?.requestId === swap.requestId) store?.removeItem(PENDING_KEY + swap.wallet);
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
 * `out` is the output of the order when this run placed the swap, else null.
 */
async function settle(swap: PendingSwap, run: Run, out: string | null): Promise<void> {
  const label = labelOf(swap);
  for (let tries = 1; tries <= MAX_TRIES; tries++) {
    run.onStep({ kind: "sending", tries, swap: label, out });
    const body = { requestId: swap.requestId, signedTransaction: swap.signedTransaction };
    const r = await run.post<SwapResult>("/api/swap/execute", body, requestSignal(run, EXECUTE_TIMEOUT_MS));
    if (run.signal.aborted) return;
    if (r.ok && isResult(r.data)) {
      drop(run.store, swap);
      run.onStep({ kind: "done", ok: r.data.status === "Success", signature: r.data.signature, swap: label, out });
      return;
    }
    const final = r.ok ? undefined : FINAL[r.error.code];
    if (final) {
      drop(run.store, swap);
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
 * Orders for `wallet`, asks the wallet to sign, keeps the signed swap, then settles it. The wallet must stay the same from the
 * order to the signature: a change stops the flow before anything is kept or sent. A refused signature keeps nothing, and so does
 * a stop while the wallet signs. When another flow kept a swap of this wallet in the meantime, the new swap is never sent and
 * the kept one is settled instead. It fails closed on storage: it orders only when the browser can keep the swap, and it sends
 * the swap only when the kept entry reads back. An order whose output is more than 2% below `expectedOut`, or that has no
 * `expectedOut`, stops before the signature as `moved`.
 */
async function place(input: TradeInput, wallet: string, run: Run): Promise<void> {
  if (!storageWorks(run.store)) {
    run.onStep({ kind: "error", message: NO_STORAGE });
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
  const out = order.data.outAmount;
  if (input.expectedOut === null || BigInt(out) * 100n < BigInt(input.expectedOut) * MIN_OUT_PERCENT) {
    run.onStep({ kind: "moved", out });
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
  const kept = keep(run.store, swap);
  if (!kept) {
    run.onStep({ kind: "error", message: NOT_KEPT });
    return;
  }
  await settle(kept, run, kept.requestId === swap.requestId ? out : null);
}

/**
 * Runs `body` while this site holds the browser-wide lock `LOCK_NAME`, so two tabs never order or settle at the same time.
 * With `wait` false it takes the lock only when it is free and returns false when it is not. With `wait` true it waits for the
 * lock until `signal` aborts, so a run that is just stopping, or a run in another tab, delays a resume but does not cancel it.
 * Without `navigator.locks` it runs at once, and only the lock of the trader guards the flow, in this tab.
 */
async function exclusive(locks: Locks | null, wait: boolean, signal: AbortSignal, body: () => Promise<void>): Promise<boolean> {
  if (!locks) {
    await body();
    return true;
  }
  return locks.request(LOCK_NAME, wait ? { signal } : { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await body();
    return true;
  });
}

/**
 * The trade flow of one page. Only one run at a time in the whole browser: a second call of this trader while a run is going does
 * nothing, so a double tap sends one order, and a `start` while another tab holds the lock shows `BUSY_ELSEWHERE` and orders nothing.
 * Both act only on the kept swap of the signed-in wallet. `start` settles that kept swap first and never orders while one is kept.
 * `resume` waits for the lock and settles that kept swap, as after a reload. Each returns false when it did not run. `stop` ends
 * the run now: its request is aborted, it says nothing more, and a kept swap stays kept for a later resume. A run stopped before it
 * gets the lock sends nothing. A stopped run does not block the next one.
 */
export function createTrader(deps: TradeDeps): { start(input: TradeInput): Promise<boolean>; resume(): Promise<boolean>; stop(): void } {
  let current: { controller: AbortController; kind: "start" | "resume" } | null = null;
  const guarded = async (kind: "start" | "resume", body: (run: Run) => Promise<void>): Promise<boolean> => {
    if (current && !current.controller.signal.aborted) {
      if (kind === "start" && current.kind === "resume") deps.onStep({ kind: "error", message: BUSY_ELSEWHERE });
      return false;
    }
    const controller = new AbortController();
    current = { controller, kind };
    const { signal } = controller;
    const run: Run = { ...deps, signal, onStep: (step) => signal.aborted || deps.onStep(step) };
    try {
      const ran = await exclusive(deps.locks, kind === "resume", signal, async () => {
        if (!signal.aborted) await body(run);
      });
      if (!ran) run.onStep({ kind: "error", message: BUSY_ELSEWHERE });
      return ran;
    } catch {
      run.onStep({ kind: "error", message: MESSAGES.INTERNAL });
      return true;
    } finally {
      if (current?.controller === controller) current = null;
    }
  };
  return {
    start: (input) =>
      guarded("start", async (run) => {
        const wallet = run.wallet().address;
        if (!wallet) return run.onStep({ kind: "error", message: SIGNED_OUT });
        const kept = readPending(run.store, wallet);
        await (kept ? settle(kept, run, null) : place(input, wallet, run));
      }),
    resume: () =>
      guarded("resume", async (run) => {
        const kept = readPending(run.store, run.wallet().address);
        if (kept) await settle(kept, run, null);
      }),
    stop: () => current?.controller.abort(),
  };
}

/**
 * The raw balances of `holdings` in the brand `rwaId` as one text. A trade changes it, and a price change does not, so a wallet
 * answer with the same text still shows the balance from before the trade.
 */
export function balancesOf(holdings: Holding[], rwaId: string): string {
  return holdings
    .filter((h) => h.rwaId === rwaId)
    .map((h) => `${h.mint}:${h.rawAmount}`)
    .join(",");
}

/** `navigator.locks`, or null when the browser has none. */
export function browserLocks(): Locks | null {
  return typeof navigator !== "undefined" && navigator.locks ? navigator.locks : null;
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

/**
 * An order the user is about to confirm. `given` is the line that the price does not change: what a buy pays or what a sell sells.
 * `perUnit` is the worth on screen of one raw unit of the output: shares of the stock for a buy, USDC for a sell. `quotedAt` is
 * the time of the amount in `expectedOut`, in ms since the epoch.
 */
export type TradePlan = TradeInput & { given: [label: string, value: string]; perUnit: number; quotedAt: number };

type Brand = { name: string; symbol: string };

const USDC_PER_UNIT = 1e-6;

/** The lines of the confirm sheet for the output `out` in raw units, the USDC line first. By default `out` is the confirmed amount. */
export function planRows(plan: TradePlan, out: string | null = plan.expectedOut): Array<[label: string, value: string]> {
  const value = out === null ? null : Number(out) * plan.perUnit;
  if (plan.side === "sell") return [["You get about", usdc(value)], plan.given];
  return [plan.given, ["You get about", value === null ? "–" : `${amount(value)} ${plan.symbol}`]];
}

/** The plan with the real output of an order, quoted at `now`, as the amount to confirm. */
export function repriced(plan: TradePlan, out: string, now: number): TradePlan {
  return { ...plan, expectedOut: out, quotedAt: now };
}

/** The order of `plan` at `now`. An amount older than `QUOTE_TTL_MS` is not fresh, so that order stops before the signature. */
export function orderOf(plan: TradePlan, now: number): TradeInput {
  return { ...plan, expectedOut: now - plan.quotedAt <= QUOTE_TTL_MS ? plan.expectedOut : null };
}

/**
 * The buy of `usd`, the checked decimal text of the amount box, with the best pick of `best`, which arrived at `quotedAt`.
 * Null when no version has a price for it.
 */
export function buyPlan(usd: string, best: BestResult, brand: Brand, quotedAt: number): TradePlan | null {
  if (!best.best) return null;
  return {
    side: "buy",
    brand: brand.name,
    symbol: brand.symbol,
    mint: best.best.mint,
    amount: usd,
    expectedOut: best.best.outAmount,
    given: ["You pay", usdc(Number(usd))],
    perUnit: best.best.shares / Number(best.best.outAmount),
    quotedAt,
  };
}

/**
 * The sale of `fraction` of `holding` at `now`, or null when that part has no whole token unit. Its amount is the value of the
 * wallet answer, or none when the wallet answer has no value.
 */
export function sellPlan(fraction: number, holding: Holding, brand: Brand, now: number): TradePlan | null {
  const units = sellAmount(holding.rawAmount, fraction);
  if (!units) return null;
  const option = holding.sellOptions.find((o) => o.fraction === fraction);
  const value = option?.valueUsd ?? null;
  const shares = option?.shares ?? null;
  return {
    side: "sell",
    brand: brand.name,
    symbol: brand.symbol,
    mint: holding.mint,
    amount: units,
    expectedOut: value !== null && Number.isFinite(value) ? String(Math.round(value / USDC_PER_UNIT)) : null,
    given: ["You sell", shares !== null ? `${amount(shares)} ${brand.symbol}` : `${Math.round(fraction * 100)}% of your ${brand.symbol}`],
    perUnit: USDC_PER_UNIT,
    quotedAt: now,
  };
}
