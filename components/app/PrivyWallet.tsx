"use client";

import { PrivyProvider, useDepositFunds, useModalStatus, usePrivy, type PrivyClientConfig } from "@privy-io/react-auth";
import { defaultSolanaRpcsPlugin, toSolanaWalletConnectors, useCreateWallet, useExportWallet, useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { privyOriginAllowed, reloadPage, unavailable } from "../../lib/client/privy-start.ts";
import { WALLET_TIMEOUT_MS, needsWallet, toWalletState } from "../../lib/client/privy-wallet.ts";
import type { WalletState } from "../../lib/client/wallet.tsx";

const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/**
 * Sign-in with Google or with Phantom. Privy makes an embedded Solana wallet at sign-in for every user without one, also when the user
 * has another wallet (`all-users`). No Ethereum wallet is made. The Privy-hosted Solana RPC serves the signing screen of the embedded wallet,
 * so the app sends no RPC URL to the browser. It is a function, so the Solana wallet connectors start only when the Privy branch mounts.
 * WalletConnect is off: Phantom connects through its browser extension or its mobile link, so the app does not start the WalletConnect client.
 */
function privyConfig(): PrivyClientConfig {
  return {
    loginMethods: ["google", "wallet"],
    appearance: { theme: "light", accentColor: "#0A5FE0", walletChainType: "solana-only", walletList: ["phantom"], landingHeader: "Sign in to Owndex" },
    embeddedWallets: { ethereum: { createOnLogin: "off" }, solana: { createOnLogin: "all-users" } },
    externalWallets: { walletConnect: { enabled: false }, solana: { connectors: toSolanaWalletConnectors() } },
    plugins: [defaultSolanaRpcsPlugin()],
  };
}

type Props = { appId: string; onState(state: WalletState): void };

/**
 * Reads the Privy hooks and sends the matching `WalletState` to `onState`.
 * `latest` holds the newest snapshot, so a `signTransaction` from an older state checks the wallet of now.
 * A sign-in request waits in `loginWanted` until the SDK is ready and the user is signed out, so "sign in again" works after the sign-out ends.
 * When a signed-in user has no Solana wallet and no Privy screen is open, it asks the SDK for one, once per user.
 * A refusal, or no wallet after `WALLET_TIMEOUT_MS`, gives the `no-wallet` issue. A wallet that comes later still counts.
 * `actionError` holds the last failed sign-out, funding or export for the wallet page.
 */
function Bridge({ onState }: Pick<Props, "onState">) {
  const { ready, error, authenticated, user, login, logout } = usePrivy();
  const solana = useWallets();
  const { isOpen } = useModalStatus();
  const { createWallet } = useCreateWallet();
  const { signTransaction } = useSignTransaction();
  const { exportWallet } = useExportWallet();
  const { depositFunds } = useDepositFunds();
  const sdkReady = ready && solana.ready;
  const [loginWanted, setLoginWanted] = useState(false);
  const [creation, setCreation] = useState<{ user: string | null; failed: boolean } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const userId = user?.id ?? null;
  const tried = creation !== null && creation.user === userId;
  const walletFailed = tried && creation.failed;

  const makeWallet = useCallback(() => {
    setCreation({ user: userId, failed: false });
    createWallet().catch(() => setCreation({ user: userId, failed: true }));
  }, [userId, createWallet]);

  useEffect(() => {
    if (!loginWanted || !sdkReady || authenticated) return;
    setLoginWanted(false);
    login();
  }, [loginWanted, sdkReady, authenticated, login]);

  const snapshot = useMemo(
    () => ({
      ready: sdkReady,
      failed: error !== null,
      authenticated,
      accounts: user?.linkedAccounts ?? [],
      wallets: solana.wallets,
      walletFailed,
      error: actionError,
    }),
    [sdkReady, error, authenticated, user, solana.wallets, walletFailed, actionError],
  );
  const latest = useRef(snapshot);
  useEffect(() => {
    latest.current = snapshot;
  }, [snapshot]);

  const waiting = needsWallet(snapshot) && !walletFailed && !isOpen;
  useEffect(() => {
    if (waiting && !tried) makeWallet();
  }, [waiting, tried, makeWallet]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setCreation({ user: userId, failed: true }), WALLET_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [waiting, userId]);

  const value = useMemo(
    () =>
      toWalletState(snapshot, {
        current: () => latest.current,
        login: () => setLoginWanted(true),
        logout,
        createWallet: makeWallet,
        sign: async (wallet, transaction) => (await signTransaction({ transaction, wallet, chain: "solana:mainnet" })).signedTransaction,
        fund: (address) => depositFunds({ destination: { asset: USDC_MINT, chain: SOLANA_MAINNET, wallet: address }, fiat: {} }),
        exportKey: (address) => exportWallet({ address }),
        report: setActionError,
        reload: reloadPage,
      }),
    [snapshot, logout, makeWallet, signTransaction, exportWallet, depositFunds],
  );

  useEffect(() => onState(value), [value, onState]);
  return null;
}

/** Mounts the Privy provider with its config, made once per mount. */
function PrivyRoot({ appId, onState }: Props) {
  const [config] = useState(privyConfig);
  return (
    <PrivyProvider appId={appId} config={config}>
      <Bridge onState={onState} />
    </PrivyProvider>
  );
}

/**
 * The Privy branch of the app wallet. It renders no page content: it sends the wallet state up through `onState`.
 * On a page where the SDK cannot start, for example `http://192.168.x.x`, it mounts nothing and sends the unavailable state.
 * It is memoized, so a new wallet state in the parent does not render the Privy tree again.
 */
function PrivyWallet({ appId, onState }: Props) {
  const allowed = privyOriginAllowed(window.location);
  useEffect(() => {
    if (!allowed) onState(unavailable(reloadPage));
  }, [allowed, onState]);
  return allowed ? <PrivyRoot appId={appId} onState={onState} /> : null;
}

export default memo(PrivyWallet);
