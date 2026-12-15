"use client";

import { useState } from "react";
import type { BrandResponse } from "@owndex/core/brand.ts";
import type { Holding } from "@owndex/core/wallet.ts";
import { amount, usd } from "../../../lib/format.ts";
import { checkAmount } from "../../../lib/order-view.ts";
import type { BestState } from "./hooks.ts";
import { Fee, TradeSheet } from "./TradeSheet.tsx";
import { useTrade, type Trade } from "./useTrade.ts";

const QUICK_AMOUNTS = [1, 5, 10];

type Props = { brand: BrandResponse; text: string; onText(text: string): void; best: BestState; holding: Holding | null; updating: boolean; onTraded(): void };

/**
 * The buy form of the order panel. The estimate reads in shares, as "What you own" says 1 token = 1 share; the ticker would
 * read as a second unit next to the token symbol.
 */
function BuyForm({ brand, text, onText, best, trade }: Omit<Props, "holding" | "updating" | "onTraded"> & { trade: Trade }) {
  const check = checkAmount(text, brand.order);
  const fresh = check.usd !== null && best.best !== null && best.best.usd === check.usd ? best.best : null;
  const pick = fresh?.best ?? null;
  const shown = check.usd === null ? null : ((fresh ?? best.best)?.best ?? null);
  const estimate = shown ? `${amount(shown.shares)} ${shown.shares === 1 ? "share" : "shares"}` : best.loading ? "…" : "–";
  const waiting = check.usd !== null && !fresh && best.loading;
  const failed = check.usd !== null && !fresh && !best.loading && best.error !== null;
  const signInOff = pick !== null && trade.signIn?.run === null;
  const label =
    check.usd === null ? (text.trim() === "" ? "Enter an amount" : "Check the amount") : waiting ? "Checking the price…" : !pick ? `Own ${brand.name}` : trade.signedIn ? `Own ${usd(check.usd)} of ${brand.name}` : (trade.signIn?.label ?? "Sign in to own");
  return (
    <>
      <label className="tr-lbl" htmlFor="bp-amt">
        <span>How much do you want to own?</span>
      </label>
      <label className="tr-in" htmlFor="bp-amt">
        <input
          id="bp-amt"
          inputMode="decimal"
          maxLength={10}
          autoComplete="off"
          placeholder="0"
          value={text}
          aria-describedby="bp-amt-msg"
          aria-invalid={check.message !== null}
          onChange={(e) => onText(e.target.value)}
        />
        <span className="tr-cur">
          <img src="/usdc.png" alt="" width={22} height={22} />USDC
        </span>
      </label>
      <div className="tr-chips">
        {QUICK_AMOUNTS.map((v) => (
          <button key={v} type="button" className={text === String(v) ? "on" : ""} aria-pressed={text === String(v)} onClick={() => onText(String(v))}>
            ${v}
          </button>
        ))}
      </div>
      <div className="tr-rows" aria-live="polite">
        <div>
          <span>You get about</span>
          <b className={`mono${fresh ? "" : " bp-stale"}`}>{estimate}</b>
        </div>
        <Fee />
      </div>
      <div className="bp-msg" id="bp-amt-msg" aria-live="polite">
        {check.message && <p className="note warn">{check.message}</p>}
        {fresh && !pick && <p className="note warn">No version can be bought for this amount right now. Try a smaller amount.</p>}
        {failed && (
          <p className="note err">
            {best.error}{" "}
            <button type="button" className="link-in" onClick={best.retry}>
              Try again
            </button>
          </p>
        )}
      </div>
      <button
        type="button"
        className={signInOff ? "btn tr-go signin-off" : "btn tr-go"}
        aria-disabled={signInOff ? "true" : undefined}
        disabled={check.usd === null || !fresh || !pick}
        onClick={() => fresh && check.amount !== null && trade.onBuy(check.amount, fresh, best.at)}
      >
        {label}
      </button>
      <p className="tr-foot">{trade.signedIn ? "Next, you approve it in your wallet. It takes a few seconds." : (trade.signIn?.note ?? "Sign in with Google or Phantom. No crypto app needed with Google.")}</p>
    </>
  );
}

/** The sell side. While `updating`, the holding can still show the balance from before the last trade, so Sell is off. */
function SellForm({ brand, holding, updating, trade }: { brand: BrandResponse; holding: Holding; updating: boolean; trade: Trade }) {
  const [fraction, setFraction] = useState<number>(1);
  const plan = holding.sellOptions.find((o) => o.fraction === fraction);
  const percent = `${Math.round(fraction * 100)}%`;
  const change = holding.pnlUsd;
  if (!plan) return null;
  return (
    <>
      <div className="tr-pos bp-pos">
        <div>
          <span className="k">You own</span>
          <b>{holding.shares !== null ? `${amount(holding.shares)} ${brand.symbol}` : brand.symbol}</b>
        </div>
        <div>
          <span className="k">Worth now</span>
          <b>{usd(holding.valueUsd)}</b>
        </div>
        {change !== null && Number.isFinite(change) && (
          <div>
            <span className="k">Change</span>
            <b className={change >= 0 ? "up" : "dn"}>
              {change >= 0 ? "▲ +" : "▼ −"}
              {usd(Math.abs(change))}
            </b>
          </div>
        )}
      </div>
      <div className="tr-lbl">
        <span>How much do you want to sell?</span>
      </div>
      <div className="tr-chips">
        {holding.sellOptions.map(({ fraction: f }) => (
          <button key={f} type="button" className={f === fraction ? "on" : ""} aria-pressed={f === fraction} onClick={() => setFraction(f)}>
            {Math.round(f * 100)}%
          </button>
        ))}
      </div>
      <div className="tr-rows">
        <div>
          <span>You sell</span>
          <b className="mono">{plan.shares !== null ? `${amount(plan.shares)} ${plan.shares === 1 ? "share" : "shares"}` : percent}</b>
        </div>
        <div>
          <span>You get about</span>
          <b>{usd(plan.valueUsd)}</b>
        </div>
        <Fee />
      </div>
      <div className="bp-msg">{plan.tooSmall && <p className="note warn">{`The smallest sale is $${brand.order.minUsd.toLocaleString("en-US")}, or sell all of it.`}</p>}</div>
      <button type="button" className="btn tr-go sell" disabled={plan.tooSmall || updating} onClick={() => trade.onSell(fraction, holding)}>
        {updating ? "Updating your balance…" : plan.valueUsd !== null ? `Sell ${usd(plan.valueUsd)}` : `Sell ${percent}`}
      </button>
      <p className="tr-foot">Next, you approve it in your wallet. It takes a few seconds.</p>
    </>
  );
}

/**
 * The order panel. A brand that no version trades gets one plain line and no control.
 * Otherwise it shows the buy form, and a Buy and Sell switch when the wallet holds this brand.
 * The buttons call `useTrade`: a signed-out user is asked to sign in, a signed-in user gets the confirm sheet.
 * The sheet also shows on a brand that no version trades, so a swap that a reload left can finish there. `onTraded` runs when a swap lands.
 */
export function OrderPanel({ brand, text, onText, best, holding, updating, onTraded }: Props) {
  const [side, setSide] = useState<"buy" | "sell">("buy");
  const trade = useTrade(brand, onTraded);
  if (!brand.tradable) {
    return (
      <aside className="tr-card bp-order" aria-label="Buy">
        <p className="bp-na">Not buyable on Solana yet. You can still follow it.</p>
        <TradeSheet trade={trade} />
      </aside>
    );
  }
  const selling = side === "sell" && holding !== null;
  return (
    <aside className="tr-card bp-order" aria-label={`Own a piece of ${brand.name}`}>
      <div className="tr-oh">Own a piece of {brand.name}</div>
      {holding && (
        <div className="tr-seg">
          <button type="button" className={side === "buy" ? "on buy" : ""} aria-pressed={side === "buy"} onClick={() => setSide("buy")}>
            Buy
          </button>
          <button type="button" className={side === "sell" ? "on sell" : ""} aria-pressed={side === "sell"} onClick={() => setSide("sell")}>
            Sell
          </button>
        </div>
      )}
      {selling ? <SellForm brand={brand} holding={holding} updating={updating} trade={trade} /> : <BuyForm brand={brand} text={text} onText={onText} best={best} trade={trade} />}
      <TradeSheet trade={trade} />
    </aside>
  );
}
