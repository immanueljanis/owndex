"use client";

import dynamic from "next/dynamic";
import { Component, useEffect, useState, type ReactNode } from "react";
import { LOADING, READY_TIMEOUT_MS, privyAppId, reloadPage, unavailable } from "../../lib/client/privy-wallet.ts";
import { NO_SIGN_IN, WalletProvider, type WalletState } from "../../lib/client/wallet.tsx";

/** The Privy app id from the build. Next puts it into the client bundle at build time. An id that is not 25 characters counts as none. */
const APP_ID = privyAppId(process.env.NEXT_PUBLIC_PRIVY_APP_ID);

/** The Privy branch. It loads in the browser only, and only when the build has an app id. */
const PrivyWallet = dynamic(() => import("./PrivyWallet.tsx"), { ssr: false });

/** Renders nothing and calls `onError` when the Privy branch throws, for example when the SDK refuses its config, so the pages stay up. */
class PrivyBoundary extends Component<{ onError(): void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onError();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

/**
 * The wallet of the app. Without a valid `NEXT_PUBLIC_PRIVY_APP_ID` it loads no Privy code, and sign-in is not set up.
 * With one, the pages render at once in the loading state, and the Privy branch sends the wallet state when it runs.
 * When the Privy branch throws, or its code or the SDK is still loading after `READY_TIMEOUT_MS`, sign-in is unavailable and the pages stay up.
 * A state that the Privy branch sends later replaces it.
 */
export function AppWallet({ children }: { children: ReactNode }) {
  const [state, setState] = useState<WalletState>(APP_ID ? LOADING : NO_SIGN_IN);
  const loading = state === LOADING;
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setState(unavailable(reloadPage)), READY_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [loading]);
  return (
    <WalletProvider value={state}>
      {children}
      {APP_ID && (
        <PrivyBoundary onError={() => setState(unavailable(reloadPage))}>
          <PrivyWallet appId={APP_ID} onState={setState} />
        </PrivyBoundary>
      )}
    </WalletProvider>
  );
}
