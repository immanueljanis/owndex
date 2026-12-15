"use client";

import Link from "next/link";
import { BrandLogo } from "../../../../components/app/BrandLogo.tsx";
import { SignInButton, signInControl } from "../../../../components/app/SignInButton.tsx";
import { ShareWall } from "../../../../components/app/wall/ShareWall.tsx";
import { amount, usd } from "../../../../lib/format.ts";
import { useScans } from "../../../../lib/scans.ts";
import { buildWall, wallKind, type Tile } from "../../../../lib/wall.ts";
import { useWallet } from "../../../../lib/wallet.tsx";
import { useWalletView } from "../../../../lib/wallet-view.ts";
import "./wall.css";

const GRID_ICON = (
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#646E8A" strokeWidth="1.8" aria-hidden="true">
    <rect x="4" y="4" width="7" height="7" rx="2" />
    <rect x="13" y="4" width="7" height="7" rx="2" />
    <rect x="4" y="13" width="7" height="7" rx="2" />
    <rect x="13" y="13" width="7" height="7" rx="2" strokeDasharray="3 2" />
  </svg>
);

const SCAN_ICON = (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

/** One brand. An owned tile has a solid border, an Owned label and its value. A seen-only tile has a dashed border. */
function WallTile({ tile }: { tile: Tile }) {
  const body = (
    <>
      {tile.owned && <span className="stamp">Owned</span>}
      <BrandLogo brand={tile.name} symbol={tile.symbol} />
      <div className="nm">{tile.label}</div>
      {tile.owned ? (
        <>
          <div className="meta mono">{tile.shares === null ? tile.symbol : `${amount(tile.shares)} ${tile.symbol}`}</div>
          <div className="val">{usd(tile.valueUsd)}</div>
        </>
      ) : (
        <div className="meta">Not owned yet</div>
      )}
    </>
  );
  const className = tile.owned ? "tile own" : "tile scan";
  if (!tile.id) return <div className={className}>{body}</div>;
  return (
    <Link className={className} href={`/app/b/${encodeURIComponent(tile.id)}`}>
      {body}
    </Link>
  );
}

function Loading() {
  return (
    <section className="fade" aria-busy="true" aria-label="Loading your brands">
      <div className="band">
        <h1>My brands</h1>
      </div>
      <div className="tiles">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skel wall-skel" />
        ))}
      </div>
    </section>
  );
}

function Failed({ message, onRetry }: { message: string; onRetry(): void }) {
  return (
    <section className="fade narrow" role="alert">
      <div className="pg-head band">
        <h1>My brands</h1>
      </div>
      <div className="card empty">
        <p className="sub">{message}</p>
        <button className="btn line" onClick={onRetry}>
          Try again
        </button>
      </div>
    </section>
  );
}

/** The wall without a tile. `note` explains why the sign-in cannot open now, or is null when it can. */
function Empty({ signedIn, note }: { signedIn: boolean; note: string | null }) {
  return (
    <section className="fade narrow">
      <div className="pg-head band">
        <h1>My brands</h1>
      </div>
      <div className="card empty">
        <span className="lg xl" aria-hidden="true">
          {GRID_ICON}
        </span>
        <h2>No brands yet</h2>
        <p className="sub">
          {signedIn
            ? "You do not own a brand yet. Scan something you buy. Every brand starts from $1."
            : `Scan something you buy and it shows up here. ${note ?? "Sign in to see the brands you own."}`}
        </p>
        <Link className="btn" href="/app">
          Scan a brand
        </Link>
        {!signedIn && <SignInButton className="btn line">Sign in</SignInButton>}
      </div>
    </section>
  );
}

/**
 * The brand wall: every scanned brand and every brand held in the wallet, one tile each.
 * It does not wait for the sign-in service: until it is ready, the scanned brands show as for a signed-out visitor.
 */
export default function WallPage() {
  const wallet = useWallet();
  const scans = useScans();
  const { state, reload } = useWalletView(wallet.address);

  if (state.status === "loading") return <Loading />;
  if (state.status === "error") return <Failed message={state.message} onRetry={reload} />;

  const signedIn = wallet.address !== null;
  const wall = buildWall(scans, state.status === "ready" ? state.wallet : null);
  const kind = wallKind(signedIn, wall);
  if (wall.tiles.length === 0) return <Empty signedIn={signedIn} note={signInControl(wallet).note} />;

  return (
    <section className="fade wall">
      <div className="band">
        <div className="wh">
          <div className="wh-t">
            <h1>My brands</h1>
            <span className="wh-n">{wall.tiles.length}</span>
          </div>
          <div className="wall-acts">
            {kind === "signed-out" && wallet.ready && <SignInButton className="wall-in">Sign in</SignInButton>}
            <Link className="wh-scan" href="/app" aria-label="Scan a brand">
              {SCAN_ICON}
              Scan a brand
            </Link>
          </div>
        </div>
        {kind === "signed-out" && wallet.ready && <p className="wall-note">{signInControl(wallet).note ?? "Sign in to see which of these you own."}</p>}
        {signedIn && (
          <div className="wh-bar">
            <p className="wall-count">
              You own {wall.ownedCount} of {wall.tiles.length} {wall.tiles.length === 1 ? "brand" : "brands"}
            </p>
            {wall.ownedCount > 0 && (
              <div className="wh-val">
                <span>Worth now</span>
                <b>{usd(wall.totalUsd)}</b>
              </div>
            )}
          </div>
        )}
        {kind === "none-owned" && <p className="wall-msg">You do not own any of these yet. Every brand starts from $1.</p>}
      </div>
      <div className="tiles">
        {wall.tiles.map((tile, i) => (
          <WallTile key={tile.id ?? `held-${i}`} tile={tile} />
        ))}
      </div>
      <ShareWall tiles={wall.tiles} />
      <p className="legal wall-legal">Scans are saved in this browser only. A new phone starts fresh, but what you own comes back from your wallet.</p>
    </section>
  );
}
