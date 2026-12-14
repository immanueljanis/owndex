"use client";

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { MOVED, planRows, type SwapLabel, type TradeStep } from "../../../lib/client/trade.ts";
import type { Trade } from "./useTrade.ts";

const TITLE_ID = "trade-sheet-title";
const FAILED_TITLE = "The swap did not go through";
const FAILED_LINE = "It reached Solana but failed there. Your money did not move.";

const CHECK = (
  <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

const MARK = (
  <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
    <path d="M12 6.5v7M12 17.5h.01" />
  </svg>
);

/** The network fee line of the order panel and the confirm sheet. Owndex pays it. */
export function Fee() {
  return (
    <div>
      <span>Network fee</span>
      <b>
        $0 <em>we pay it</em>
      </b>
    </div>
  );
}

function solscan(signature: string): string {
  return `https://solscan.io/tx/${encodeURIComponent(signature)}`;
}

/** The title and the line under it while a request or the wallet runs. A swap that this run did not place names its brand. */
function waitWords(step: Extract<TradeStep, { kind: "ordering" | "signing" | "sending" }>, resumed: boolean): [string, string] {
  if (step.kind === "ordering") return ["Preparing your order", "This takes a few seconds."];
  if (step.kind === "signing") return ["Approve it in your wallet", "Check the amount in your wallet, then approve it."];
  if (resumed) return ["Finishing your last order", `We are checking your ${step.swap.brand} order. You can close this. We check it again when you come back.`];
  if (step.tries === 1) return ["Sending your order", "It takes a few seconds. You can close this. We check it again when you come back."];
  return ["Checking your order", "We are still checking if your order went through. You can close this. We check it again when you come back."];
}

function doneTitle(swap: SwapLabel): string {
  return swap.side === "buy" ? `You own a piece of ${swap.brand}` : `You sold your ${swap.brand} part`;
}

function Rows({ rows }: { rows: Array<[string, string]> }) {
  return (
    <div className="tr-rows">
      {rows.map(([label, value]) => (
        <div key={label}>
          <span>{label}</span>
          <b className="mono">{value}</b>
        </div>
      ))}
      <Fee />
    </div>
  );
}

function Result({ dot, title, line, children }: { dot: "ok" | "no"; title: string; line: string; children: ReactNode }) {
  return (
    <div className="ts-res">
      <div className={dot === "ok" ? "okdot" : "okdot no"}>{dot === "ok" ? CHECK : MARK}</div>
      <h2 id={TITLE_ID}>{title}</h2>
      <p className="sub">{line}</p>
      {children}
    </div>
  );
}

function Body({ trade }: { trade: Trade }) {
  const { plan, step } = trade;
  if (step && (step.kind === "ordering" || step.kind === "signing" || step.kind === "sending")) {
    const [title, line] = waitWords(step, step.kind === "sending" && step.out === null);
    return (
      <div className="ts-res">
        <div className="spin" aria-hidden="true" />
        <h2 id={TITLE_ID}>{title}</h2>
        <p className="sub">{line}</p>
        {trade.closable && (
          <button type="button" className="btn line" onClick={trade.close}>
            Close
          </button>
        )}
      </div>
    );
  }
  if (step?.kind === "ended") {
    return (
      <Result dot="no" title={`Your ${step.swap.brand} order`} line={step.message}>
        <button type="button" className="btn" autoFocus onClick={trade.close}>
          Close
        </button>
      </Result>
    );
  }
  if (step?.kind === "done") {
    return (
      <Result
        dot={step.ok ? "ok" : "no"}
        title={step.ok ? doneTitle(step.swap) : FAILED_TITLE}
        line={step.ok ? "It can take a minute to show in My brands." : FAILED_LINE}
      >
        {plan && step.ok && step.out !== null && <Rows rows={planRows(plan, step.out)} />}
        <a className="link" href={solscan(step.signature)} target="_blank" rel="noopener noreferrer">
          See it on Solscan
        </a>
        <button type="button" className="btn" autoFocus onClick={trade.close}>
          Done
        </button>
      </Result>
    );
  }
  if (step?.kind === "unknown") {
    return (
      <Result dot="no" title="We are still checking" line={`Your ${step.swap.brand} order may still go through, so do not order again yet. Try again later. We also check it when you come back.`}>
        <button type="button" className="btn" autoFocus onClick={trade.checkAgain}>
          Check again
        </button>
        <button type="button" className="btn line" onClick={trade.close}>
          Close
        </button>
      </Result>
    );
  }
  if (!plan) {
    return (
      <div className="ts-res">
        <h2 id={TITLE_ID}>This order did not go through</h2>
        {step?.kind === "error" && <p className="note err">{step.message}</p>}
        <button type="button" className="btn" autoFocus onClick={trade.close}>
          Close
        </button>
      </div>
    );
  }
  const buy = plan.side === "buy";
  const failed = step?.kind === "error" ? step.message : null;
  const note = failed ?? (step?.kind === "moved" ? MOVED : null);
  return (
    <>
      <p className="prov">Check your order</p>
      <h2 id={TITLE_ID}>{buy ? `Own a piece of ${plan.brand}` : `Sell your ${plan.brand} part`}</h2>
      <Rows rows={planRows(plan)} />
      {note && <p className={failed ? "note err" : "note warn"}>{note}</p>}
      <button type="button" className={buy ? "btn" : "btn sell"} autoFocus disabled={trade.running} onClick={trade.confirm}>
        {failed ? "Try again" : buy ? "Confirm" : "Confirm sale"}
      </button>
      <button type="button" className="link ts-cancel" onClick={trade.close}>
        Cancel
      </button>
      <p className="tr-foot">Next, you approve it in your wallet. It takes a few seconds.</p>
    </>
  );
}

/** The words that the live region says for `step`. The confirm form says nothing here: its title names the dialog. */
function spoken(step: TradeStep | null): string {
  if (!step) return "";
  if (step.kind === "ordering" || step.kind === "signing" || step.kind === "sending") return waitWords(step, step.kind === "sending" && step.out === null).join(". ");
  if (step.kind === "done") return step.ok ? `${doneTitle(step.swap)}.` : `${FAILED_TITLE}. ${FAILED_LINE}`;
  if (step.kind === "unknown") return `We are still checking your ${step.swap.brand} order.`;
  if (step.kind === "moved") return MOVED;
  return step.message;
}

/**
 * The one live region of the sheet. It stays mounted for the whole life of the sheet and starts empty, then takes the words of
 * each step, so a screen reader says each change, the first one included.
 */
function Status({ text }: { text: string }) {
  const [said, setSaid] = useState("");
  useEffect(() => setSaid(text), [text]);
  return (
    <p className="ts-sr" role="status">
      {said}
    </p>
  );
}

/**
 * The native dialog of the sheet. It opens with `showModal`, so focus stays inside and the page behind is inert, and on close it
 * gives focus back to the control that opened it. While the wallet signs it is not modal, because a wallet window inside the page
 * must stay usable. Escape, a tap outside the sheet, and a close by the browser go through `trade.close`, which refuses while the
 * order is made or the wallet signs; the dialog then opens again.
 */
function Sheet({ trade }: { trade: Trade }) {
  const ref = useRef<HTMLDialogElement>(null);
  const signing = trade.step?.kind === "signing";
  useLayoutEffect(() => {
    const dialog = ref.current;
    const trigger = document.activeElement;
    return () => {
      dialog?.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (dialog.open) dialog.close();
    if (signing) dialog.show();
    else dialog.showModal();
  }, [signing]);
  const onCancel = (e: SyntheticEvent<HTMLDialogElement>) => {
    e.preventDefault();
    trade.close();
  };
  const onClose = () => {
    const dialog = ref.current;
    if (!dialog || dialog.open || !dialog.isConnected) return;
    trade.close();
    if (signing) dialog.show();
    else dialog.showModal();
  };
  const onClick = (e: MouseEvent<HTMLDialogElement>) => {
    if (e.target === e.currentTarget) trade.close();
  };
  return (
    <dialog ref={ref} className="scrim ts-dlg" aria-labelledby={TITLE_ID} onCancel={onCancel} onClose={onClose} onClick={onClick}>
      <div className="sheet ts">
        <div className="grab" aria-hidden="true" />
        <Body trade={trade} />
        <Status text={spoken(trade.step)} />
      </div>
    </dialog>
  );
}

/**
 * The confirm sheet and the result of a buy or sell, over the page. It shows the order with the USDC line first, the wait while the
 * order, the wallet and the execute calls run, then the result with its Solscan link, or a plain message.
 * A tap outside the sheet or Escape closes it, except while the order is made or the wallet signs.
 */
export function TradeSheet({ trade }: { trade: Trade }) {
  if (!trade.plan && !trade.step) return null;
  return createPortal(<Sheet trade={trade} />, document.body);
}
