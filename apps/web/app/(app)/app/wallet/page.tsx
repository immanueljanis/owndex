"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { BrandLogo } from "../../../../components/app/BrandLogo.tsx";
import { ISSUE_TEXT, SignInButton, signInControl } from "../../../../components/app/SignInButton.tsx";
import { amount, shortAddress, usd } from "../../../../lib/format.ts";
import { useWallet } from "../../../../lib/wallet.tsx";
import { useWalletView, type WalletViewState } from "../../../../lib/wallet-view.ts";
import type { Holding } from "@owndex/core/wallet.ts";
import "./wallet.css";

const COPY_LABEL_MS = 2000;

const WALLET_ICON = (
  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#0B1230" strokeWidth="1.8" aria-hidden="true">
    <path d="M4 7a2 2 0 0 1 2-2h11v4" />
    <rect x="4" y="7" width="16" height="12" rx="2.5" />
  </svg>
);

/** The shortened address with a Copy button. The button reads Copied for 2 seconds, or Could not copy when the browser refuses. */
function CopyAddress({ address }: { address: string }) {
  const [label, setLabel] = useState("Copy");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    let next = "Copied";
    try {
      await navigator.clipboard.writeText(address);
    } catch {
      next = "Could not copy";
    }
    setLabel(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setLabel("Copy"), COPY_LABEL_MS);
  };

  return (
    <div className="addr">
      <span title={address}>{shortAddress(address)}</span>
      <button onClick={copy}>{label}</button>
      <span className="wallet-sr" role="status">
        {label === "Copy" ? "" : label}
      </span>
    </div>
  );
}

function HoldingRow({ holding }: { holding: Holding }) {
  const { brand: name, ticker } = holding;
  const body = (
    <>
      <BrandLogo brand={name} symbol={ticker} />
      <span className="wallet-hn">
        <b>{name}</b>
        <small>{holding.shares === null ? ticker : `${amount(holding.shares)} ${ticker}`}</small>
      </span>
      <span className="wallet-hv">{usd(holding.valueUsd)}</span>
    </>
  );
  if (!holding.rwaId) return <div className="wallet-row">{body}</div>;
  return (
    <Link className="wallet-row" href={`/app/b/${encodeURIComponent(holding.rwaId)}`}>
      {body}
    </Link>
  );
}

function Balance({ state, onRetry }: { state: WalletViewState; onRetry(): void }) {
  if (state.status === "loading") return <div className="skel wallet-skel" aria-busy="true" aria-label="Loading your balance" />;
  if (state.status === "error") {
    return (
      <div className="wallet-err" role="alert">
        {state.message}
        <button className="link" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }
  if (state.status !== "ready") return null;
  const { usdc, totalUsd, holdings } = state.wallet;
  return (
    <>
      <div className="wallet-usdc">{usd(usdc)}</div>
      <p className="wallet-hint">USDC is a digital dollar. 1 USDC is about $1.</p>
      {holdings.length > 0 && <p className="wallet-hint">Plus {usd(totalUsd)} in brands you own</p>}
      {usdc === 0 && <p className="wallet-zero">You have no USDC yet. Tap Add USDC to put some in your wallet.</p>}
    </>
  );
}

/** The last failed sign-out, funding or export, or nothing. */
function ActionError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p className="wallet-err" role="alert">
      {message}
    </p>
  );
}

/** The wallet screen: USDC balance, address, funding, export, sign out and the brands held. After a deposit is sent, the balance loads again. */
export default function WalletPage() {
  const wallet = useWallet();
  const { state, reload } = useWalletView(wallet.address);

  if (!wallet.ready) {
    return (
      <section className="fade narrow" aria-busy="true" aria-label="Loading your wallet">
        <div className="pg-head band">
          <h1>Wallet</h1>
        </div>
        <div className="skel wallet-skel" />
      </section>
    );
  }

  const issue = wallet.issue ? ISSUE_TEXT[wallet.issue] : null;
  if (issue?.signedIn) {
    return (
      <section className="fade narrow">
        <div className="pg-head band">
          <h1>Your wallet</h1>
          <p className="sub" role="status">
            {issue.message}
          </p>
        </div>
        <div className="card empty">
          <span className="lg xl" aria-hidden="true">
            {WALLET_ICON}
          </span>
          {issue.action && (
            <button type="button" className="btn" onClick={wallet.retry}>
              {issue.action}
            </button>
          )}
          <button type="button" className="link" onClick={wallet.signOut}>
            Sign out
          </button>
          <ActionError message={wallet.error} />
        </div>
      </section>
    );
  }

  if (!wallet.address) {
    return (
      <section className="fade narrow">
        <div className="pg-head band">
          <h1>Your wallet</h1>
          <p className="sub">{signInControl(wallet).note ?? "Sign in only to buy, sell and see what you own. You can scan and read answers without it."}</p>
        </div>
        <div className="card empty">
          <span className="lg xl" aria-hidden="true">
            {WALLET_ICON}
          </span>
          <SignInButton className="btn">Sign in</SignInButton>
        </div>
      </section>
    );
  }

  const holdings = state.status === "ready" ? state.wallet.holdings : [];
  return (
    <section className="fade narrow">
      <div className="pg-head band">
        <h1>Wallet</h1>
        <p className="sub">
          {wallet.via === "phantom" ? "Connected with Phantom." : "Made for you when you signed in with Google."} Owndex never holds your money.
        </p>
      </div>
      <div className="card wallet-card">
        <div className="k">USDC to spend</div>
        <Balance state={state} onRetry={reload} />
        <button className="btn" onClick={() => void wallet.fund().then((deposited) => deposited && reload())}>
          Add USDC
        </button>
      </div>
      <div className="k wallet-k">Your wallet address</div>
      <div className="card wallet-address">
        <CopyAddress address={wallet.address} />
        <p className="legal wallet-note">Send only USDC on Solana to this address.</p>
      </div>
      {holdings.length > 0 && (
        <>
          <div className="k wallet-k">Brands you own</div>
          <ul className="wallet-hold">
            {holdings.map((h) => (
              <li key={h.mint}>
                <HoldingRow holding={h} />
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="wallet-actions">
        {wallet.via === "google" && (
          <button className="btn line" onClick={wallet.exportWallet}>
            Export wallet
          </button>
        )}
        <button className="link" onClick={wallet.signOut}>
          Sign out
        </button>
      </div>
      <ActionError message={wallet.error} />
    </section>
  );
}
