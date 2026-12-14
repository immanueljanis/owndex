import { useEffect, useRef, useState } from "react";
import type { BestResult } from "../../../lib/best.ts";
import type { Holding } from "../../../lib/wallet.ts";
import { post } from "../../../lib/client/api.ts";
import { browserLocks, browserStore, buyPlan, createTrader, orderOf, readPending, repriced, sellPlan, type TradePlan, type TradeStep } from "../../../lib/client/trade.ts";
import { useWallet } from "../../../lib/client/wallet.tsx";
import { signInControl, type SignInControl } from "../SignInButton.tsx";

/**
 * What the order panel and the trade sheet use. `signIn` is the sign-in control of a signed-out user, or null when signed in. `usd` is the checked decimal text of an amount inside the buy limits that
 * `/api/brand/{id}` sends, and `best` is the answer for that same amount, with a best pick, which arrived at `quotedAt`. `fraction`
 * is the `fraction` of one of the `sellOptions` of `holding`. `plan` is the order on the confirm sheet and `step` is where its flow is; the sheet shows while
 * either one is set. `running` is true while a request or the wallet runs: Confirm does nothing. `closable` is false while the
 * order is made or the wallet signs; while the swap is sent the sheet can close, and the kept swap is checked again later.
 */
export type Trade = {
  signedIn: boolean;
  signIn: SignInControl | null;
  onBuy(usd: string, best: BestResult, quotedAt: number): void;
  onSell(fraction: number, holding: Holding): void;
  plan: TradePlan | null;
  step: TradeStep | null;
  running: boolean;
  closable: boolean;
  confirm(): void;
  close(): void;
  checkAgain(): void;
};

const NO_PRICE = "No version can be bought for this amount right now. Try a smaller amount.";
const SELL_TOO_SMALL = "This part is too small to sell. Sell all of it.";

/** Waits `ms`, or less when `signal` aborts first. */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

/**
 * The buy and sell flow of a brand page. A signed-out user gets the sign-in control, which does nothing while sign-in cannot open. A signed-in user gets the confirm sheet, then the
 * order, the wallet signature and the execute calls of `createTrader`. Once the wallet is ready, it resumes the swap that a reload
 * left for the signed-in wallet, and while one is kept a new buy or sell shows that swap instead of a new order. A swap of another
 * wallet is left alone and not shown. A sign-out, a wallet change or an unmount stops the run and hides the sheet; the kept swap
 * stays for later. When the order of the plan comes back with a lower amount, the plan shows that amount for a new confirm. When the
 * flow settles a swap that it did not place, the plan goes away, so the sheet never shows the rows of another order.
 * `onTraded` runs when a swap lands with success.
 */
export function useTrade(brand: { name: string; symbol: string }, onTraded: () => void): Trade {
  const wallet = useWallet();
  const live = useRef({ wallet, onTraded });
  useEffect(() => {
    live.current = { wallet, onTraded };
  });
  const [plan, setPlan] = useState<TradePlan | null>(null);
  const [step, setStep] = useState<TradeStep | null>(null);
  const [store] = useState(browserStore);
  const [trader] = useState(() =>
    createTrader({
      post: (path, body, signal) => post(path, body, fetch, signal),
      wallet: () => live.current.wallet,
      store,
      locks: browserLocks(),
      timeout: (ms) => AbortSignal.timeout(ms),
      sleep,
      onStep: (next) => {
        if (next.kind === "moved") setPlan((p) => p && repriced(p, next.out, Date.now()));
        if (next.kind === "sending" && next.out === null) setPlan(null);
        setStep(next);
        if (next.kind === "done" && next.ok) live.current.onTraded();
      },
    }),
  );
  useEffect(() => {
    if (wallet.ready && wallet.address) void trader.resume();
    return () => {
      trader.stop();
      setPlan(null);
      setStep(null);
    };
  }, [trader, wallet.ready, wallet.address]);

  const signedIn = wallet.address !== null;
  const signIn = signedIn ? null : signInControl(wallet);
  const running = step?.kind === "ordering" || step?.kind === "signing" || step?.kind === "sending";
  const closable = step?.kind !== "ordering" && step?.kind !== "signing";
  const open = (next: TradePlan | null, fallback: string) => {
    if (!signedIn) {
      signIn?.run?.();
      return;
    }
    if (running) return;
    const kept = readPending(store, wallet.address);
    setPlan(kept ? null : next);
    setStep(kept ? { kind: "unknown", swap: kept } : next ? null : { kind: "error", message: fallback });
  };
  return {
    signedIn,
    signIn,
    onBuy: (usd, best, quotedAt) => open(buyPlan(usd, best, brand, quotedAt), NO_PRICE),
    onSell: (fraction, holding) => open(sellPlan(fraction, holding, brand, Date.now()), SELL_TOO_SMALL),
    plan,
    step,
    running,
    closable,
    confirm: () => {
      if (plan && !running) void trader.start(orderOf(plan, Date.now()));
    },
    close: () => {
      if (!closable) return;
      trader.stop();
      setPlan(null);
      setStep(null);
    },
    checkAgain: () => void trader.resume(),
  };
}
