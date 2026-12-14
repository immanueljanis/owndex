"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * What every screen needs from the signed-in wallet.
 * `ready` is false while the sign-in service loads. `address` is the Solana address, or null when signed out.
 * `signTransaction` takes the serialized transaction from `/api/swap/order` and returns it signed by the user.
 */
export type WalletState = {
  ready: boolean;
  address: string | null;
  via: "google" | "phantom" | null;
  signIn(): void;
  signOut(): void;
  signTransaction(tx: Uint8Array): Promise<Uint8Array>;
  fund(): void;
  exportWallet(): void;
};

const SIGNED_OUT: WalletState = {
  ready: true,
  address: null,
  via: null,
  signIn: () => {},
  signOut: () => {},
  signTransaction: () => Promise.reject(new Error("not signed in")),
  fund: () => {},
  exportWallet: () => {},
};

const WalletContext = createContext<WalletState>(SIGNED_OUT);

/** Gives the wallet state to the app. The sign-in slice replaces `value` with the Privy wallet. */
export function WalletProvider({ value, children }: { value?: WalletState; children: ReactNode }) {
  return <WalletContext.Provider value={value ?? SIGNED_OUT}>{children}</WalletContext.Provider>;
}

/** The wallet of the user, or the signed-out state. */
export function useWallet(): WalletState {
  return useContext(WalletContext);
}
