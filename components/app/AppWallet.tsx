"use client";

import { PrivyProvider, usePrivy, useDepositFunds, type PrivyClientConfig } from "@privy-io/react-auth";
import { defaultSolanaRpcsPlugin, toSolanaWalletConnectors, useExportWallet, useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { useMemo, type ReactNode } from "react";
import { toWalletState } from "../../lib/client/privy-wallet.ts";
import { WalletProvider } from "../../lib/client/wallet.tsx";

/** The public Privy app id. Next puts it into the client bundle at build time. */
const APP_ID = process.env.NEXT_PUBLIC_PRIVY_APP_ID?.trim() || null;

const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/**
 * Sign-in with Google (Privy makes an embedded Solana wallet for users without a wallet) or with Phantom.
 * No Ethereum wallet is made. The Privy-hosted Solana RPC serves the signing screen of the embedded wallet,
 * so the app sends no RPC URL to the browser.
 */
const CONFIG: PrivyClientConfig = {
  loginMethods: ["google", "wallet"],
  appearance: { theme: "light", accentColor: "#0A5FE0", walletChainType: "solana-only", walletList: ["phantom"], landingHeader: "Sign in to Owndex" },
  embeddedWallets: { ethereum: { createOnLogin: "off" }, solana: { createOnLogin: "users-without-wallets" } },
  externalWallets: { solana: { connectors: toSolanaWalletConnectors() } },
  plugins: [defaultSolanaRpcsPlugin()],
};

/** Reads the Privy hooks and gives the app the matching `WalletState`. */
function PrivyBridge({ children }: { children: ReactNode }) {
  const { ready, error, authenticated, user, login, logout } = usePrivy();
  const solana = useWallets();
  const { signTransaction } = useSignTransaction();
  const { exportWallet } = useExportWallet();
  const { depositFunds } = useDepositFunds();

  const value = useMemo(
    () =>
      toWalletState(
        { ready: ready && solana.ready, failed: error !== null, authenticated, accounts: user?.linkedAccounts ?? [], wallets: solana.wallets },
        {
          login: () => login(),
          logout,
          sign: async (wallet, transaction) => (await signTransaction({ transaction, wallet, chain: "solana:mainnet" })).signedTransaction,
          fund: (address) => depositFunds({ destination: { asset: USDC_MINT, chain: SOLANA_MAINNET, wallet: address }, fiat: {} }),
          exportKey: (address) => exportWallet({ address }),
        },
      ),
    [ready, error, authenticated, user, login, logout, solana.ready, solana.wallets, signTransaction, exportWallet, depositFunds],
  );
  return <WalletProvider value={value}>{children}</WalletProvider>;
}

/** The wallet of the app. Without `NEXT_PUBLIC_PRIVY_APP_ID` it mounts no Privy provider, and the app stays signed out and says that sign-in is not set up. */
export function AppWallet({ children }: { children: ReactNode }) {
  if (!APP_ID) return <WalletProvider>{children}</WalletProvider>;
  return (
    <PrivyProvider appId={APP_ID} config={CONFIG}>
      <PrivyBridge>{children}</PrivyBridge>
    </PrivyProvider>
  );
}
