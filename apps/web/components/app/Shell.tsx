"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { shortAddress } from "../../lib/format.ts";
import { TAB_HREF, currentOf, type Tab } from "../../lib/nav.ts";
import { useWallet } from "../../lib/wallet.tsx";
import { CoinGeckoCredit } from "../CoinGeckoCredit.tsx";
import { OwndexMark } from "../OwndexMark.tsx";
import { ISSUE_TEXT, SignInButton } from "./SignInButton.tsx";

const LABEL: Record<Tab, string> = { scan: "Scan", wall: "My brands", wallet: "Wallet" };

const ICON: Record<Tab, ReactNode> = {
  scan: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" />
      <circle cx="12" cy="12" r="3.5" />
    </svg>
  ),
  wall: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="4" y="4" width="7" height="7" rx="2" />
      <rect x="13" y="4" width="7" height="7" rx="2" />
      <rect x="4" y="13" width="7" height="7" rx="2" />
      <rect x="13" y="13" width="7" height="7" rx="2" strokeDasharray="3 2" />
    </svg>
  ),
  wallet: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 7a2 2 0 0 1 2-2h11v4" />
      <rect x="4" y="7" width="16" height="12" rx="2.5" />
      <circle cx="16" cy="13" r="1.3" />
    </svg>
  ),
};

/** The places in the order of the top bar. The bottom bar puts Scan in the middle, under the thumb. */
const TOP_ORDER: Tab[] = ["scan", "wall", "wallet"];
const DOCK_ORDER: Tab[] = ["wall", "scan", "wallet"];

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/**
 * Whether the page sits at its top, so the top bar shows the sky through it. An IntersectionObserver watches `.top-line`,
 * a 40 px line at the top of the page, so no code runs on each scroll frame. On a laptop the page content starts 40 px
 * under the bar, so the bar turns solid just as that content reaches it, and no title slides under a transparent bar.
 */
function useAtTop(line: RefObject<HTMLDivElement | null>): boolean {
  const [atTop, setAtTop] = useState(true);
  useEffect(() => {
    const el = line.current;
    if (!el) return;
    const watch = new IntersectionObserver((entries) => setAtTop(entries[entries.length - 1].isIntersecting));
    watch.observe(el);
    return () => watch.disconnect();
  }, [line]);
  return atTop;
}

/** The link to one place. `aria-current` marks it, and the styles read that attribute, so the mark and the screen reader agree. */
function PlaceLink({ path, tab, className }: { path: string; tab: Tab; className?: string }) {
  return (
    <Link href={TAB_HREF[tab]} className={className} aria-current={currentOf(path, tab)}>
      <span className="ic">{ICON[tab]}</span>
      {LABEL[tab]}
    </Link>
  );
}

/**
 * The right side of the top bar. Signed in, it is the short wallet address and opens the wallet. Signed in with a wallet issue,
 * it opens the wallet page, which explains the issue. Else it is the sign-in button, which also shows the loading, not set up
 * and unavailable states.
 */
function Account() {
  const wallet = useWallet();
  if (wallet.address) {
    return (
      <Link className="acct" href="/app/wallet" aria-label={`Your wallet, ${shortAddress(wallet.address)}`}>
        <i className="acct-dot" aria-hidden="true" />
        <span className="mono">{shortAddress(wallet.address)}</span>
      </Link>
    );
  }
  if (wallet.issue && ISSUE_TEXT[wallet.issue].signedIn) {
    return (
      <Link className="acct" href="/app/wallet">
        <i className="acct-dot warn" aria-hidden="true" />
        Check wallet
      </Link>
    );
  }
  return <SignInButton className="acct">Sign in</SignInButton>;
}

/**
 * The app frame. The top bar sits on the sky of the landing hero, with the logo lockup, the three places on a wide screen, and
 * the account. On a laptop the bar sticks 12 px from the top, and turns solid sky blue once the page content reaches it
 * (`useAtTop`). On a phone the bar scrolls away, and the places move to a bottom bar, with Scan as the large button in the
 * middle. Then come the offline banner, which floats at the bottom of the screen, the page and the legal line.
 *
 * The sky behind the top bar is as tall as the bar. A page grows it with a `.band` element: the first child of the page root,
 * with the page title and its short line. The band reaches up behind the top bar, and the next element overlaps its lower edge.
 * A brand page with a `.bp-hero` gets a taller sky from the shell, and paints its hero on it.
 */
export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? "/app";
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const line = useRef<HTMLDivElement>(null);
  const atTop = useAtTop(line);
  return (
    <div className="shell">
      <div className="sky" aria-hidden="true" />
      <div className="top-line" ref={line} aria-hidden="true" />
      <header className={atTop ? "top" : "top solid"}>
        <div className="top-in">
          <Link className="logo" href="/" aria-label="Owndex home">
            <OwndexMark size={21} />
            Owndex
          </Link>
          <nav className="dnav" aria-label="App">
            {TOP_ORDER.map((t) => (
              <PlaceLink key={t} path={path} tab={t} />
            ))}
          </nav>
          <div className="acct-slot">
            <Account />
          </div>
        </div>
      </header>
      {!online && <div className="banner off">You are offline. Answers and orders wait until you are back.</div>}
      <main className="main">{children}</main>
      <div className="legal">
        Not investment advice. Stock tokens are issued by third parties.
        <br />
        <b>
          <CoinGeckoCredit link />
        </b>
      </div>
      <nav className="dock" aria-label="App">
        {DOCK_ORDER.map((t) => (
          <PlaceLink key={t} path={path} tab={t} className={t === "scan" ? "go" : undefined} />
        ))}
      </nav>
    </div>
  );
}
