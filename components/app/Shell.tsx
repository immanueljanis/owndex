"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSyncExternalStore, type ReactNode } from "react";
import { CoinGeckoCredit } from "../CoinGeckoCredit.tsx";
import { OwndexMark } from "../OwndexMark.tsx";

type Tab = "scan" | "wall" | "wallet";

const TABS: Array<{ t: Tab; href: string; label: string; icon: ReactNode }> = [
  {
    t: "scan",
    href: "/app",
    label: "Scan",
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" />
        <circle cx="12" cy="12" r="3.5" />
      </svg>
    ),
  },
  {
    t: "wall",
    href: "/app/wall",
    label: "My brands",
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <rect x="4" y="4" width="7" height="7" rx="2" />
        <rect x="13" y="4" width="7" height="7" rx="2" />
        <rect x="4" y="13" width="7" height="7" rx="2" />
        <rect x="13" y="13" width="7" height="7" rx="2" strokeDasharray="3 2" />
      </svg>
    ),
  },
  {
    t: "wallet",
    href: "/app/wallet",
    label: "Wallet",
    icon: (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 7a2 2 0 0 1 2-2h11v4" />
        <rect x="4" y="7" width="16" height="12" rx="2.5" />
        <circle cx="16" cy="13" r="1.3" />
      </svg>
    ),
  },
];

/** The tab of a path. A brand page counts as Scan. */
function tabOf(path: string): Tab {
  if (path.startsWith("/app/wallet")) return "wallet";
  if (path.startsWith("/app/wall")) return "wall";
  return "scan";
}

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/**
 * The app frame: top bar, offline banner, page, legal line and bottom tabs.
 * `account` fills the right side of the top bar.
 */
export function Shell({ children, account }: { children: ReactNode; account?: ReactNode }) {
  const tab = tabOf(usePathname() ?? "/app");
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  return (
    <div className="shell">
      <header className="top">
        <Link className="logo" href="/" aria-label="Owndex home">
          <OwndexMark size={18} />
          Owndex
        </Link>
        <nav className="dnav" aria-label="App">
          {TABS.map((x) => (
            <Link key={x.t} href={x.href} className={x.t === tab ? "on" : undefined} aria-current={x.t === tab ? "page" : undefined}>
              {x.label}
            </Link>
          ))}
        </nav>
        <div>{account}</div>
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
      <nav className="tabs" aria-label="App">
        {TABS.map((x) => (
          <Link key={x.t} href={x.href} className={x.t === tab ? "on" : undefined} aria-current={x.t === tab ? "page" : undefined}>
            {x.icon}
            {x.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
