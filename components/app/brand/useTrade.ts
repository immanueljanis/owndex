import { useEffect, useRef, useState } from "react";
import type { BestResult } from "../../../lib/best.ts";
import type { Holding } from "../../../lib/wallet.ts";
import { post } from "../../../lib/client/api.ts";
import { browserStore, buyPlan, createTrader, readPending, sellPlan, type TradePlan, type TradeStep } from "../../../lib/client/trade.ts";
import { useWallet } from "../../../lib/client/wallet.tsx";

/**
 * What the order panel and the trade sheet use. `usd` is an amount inside the buy limits that `/api/brand/{id}` sends, and `best` is the
 * answer for that same amount, with a best pick. `fraction` is the `fraction` of one of the `sellOptions` of `holding`.
 * `plan` is the order on the confirm sheet and `step` is where its flow is; the sheet shows while either one is set.
 * `running` is true while a request or the wallet runs: the sheet cannot close and Confirm does nothing.
 */
export type Trade = {
  signedIn: boolean;
  onBuy(usd: number, best: BestResult): void;
  onSell(fraction: number, holding: Holding): void;
  plan: TradePlan | null;
  step: TradeStep | null;
  running: boolean;
  confirm(): void;
  close(): void;
  checkAgain(): void;
};

const NO_PRICE = "No version can be bought for this amount right now. Try a smaller amount.";
const SELL_TOO_SMALL = "This part is too small to sell. Sell all of it.";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The buy and sell flow of a brand page. A signed-out user is asked to sign in. A signed-in user gets the confirm sheet, then the
 * order, the wallet signature and the execute calls of `createTrader`. On mount it resumes a swap that a reload left, and while
 * one is kept a new buy or sell shows that swap instead of a new order. `onTraded` runs when a swap lands.
 */
export function useTrade(brand: { name: string; symbol: string }, onTraded: () => void): Trade {
  const wallet = useWallet();
  const live = useRef({ wallet, onTraded });
  useEffect(() => {
    live.current = { wallet, onTraded };
  });
  const [plan, setPlan] = useState<TradePlan | null>(null);
  const [step, setStep] = useState<TradeStep | null>(null);
  const [trader] = useState(() =>
    createTrader({
      post,
      wallet: () => live.current.wallet,
      store: browserStore(),
      sleep,
      onStep: (next) => {
        setStep(next);
        if (next.kind === "done") live.current.onTraded();
      },
    }),
  );
  useEffect(() => {
    void trader.resume();
  }, [trader]);

  const signedIn = wallet.address !== null;
  const running = step?.kind === "ordering" || step?.kind === "signing" || step?.kind === "sending";
  const open = (next: TradePlan | null, fallback: string) => {
    if (!signedIn) {
      wallet.signIn();
      return;
    }
    if (running || trader.busy()) return;
    const kept = readPending(browserStore());
    setPlan(kept ? null : next);
    setStep(kept ? { kind: "unknown", swap: kept } : next ? null : { kind: "error", message: fallback });
  };
  return {
    signedIn,
    onBuy: (usd, best) => open(buyPlan(usd, best, brand), NO_PRICE),
    onSell: (fraction, holding) => open(sellPlan(fraction, holding, brand), SELL_TOO_SMALL),
    plan,
    step,
    running,
    confirm: () => {
      if (plan && !running) void trader.start(plan);
    },
    close: () => {
      if (running || trader.busy()) return;
      setPlan(null);
      setStep(null);
    },
    checkAgain: () => void trader.resume(),
  };
}
