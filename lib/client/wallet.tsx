"use client";

import { createContext, useContext, type ReactNode } from "react";
import { NO_SIGN_IN } from "./privy-wallet.ts";

/**
 * What every screen needs from the signed-in wallet.
 * `ready` is false while the sign-in service loads. `canSignIn` is false when the app has no sign-in service, so a sign-in button says so.
 * `address` is the Solana address, or null when signed out.
 * `signTransaction` takes the serialized transaction from `/api/swap/order` and returns it signed by the user. It never sends it.
 */
export type WalletState = {
  ready: boolean;
  canSignIn: boolean;
  address: string | null;
  via: "google" | "phantom" | null;
  signIn(): void;
  signOut(): void;
  signTransaction(tx: Uint8Array): Promise<Uint8Array>;
  fund(): void;
  exportWallet(): void;
};

const WalletContext = createContext<WalletState>(NO_SIGN_IN);

/** Gives the wallet state to the app. Without `value` the app is signed out and cannot sign in. */
export function WalletProvider({ value, children }: { value?: WalletState; children: ReactNode }) {
  return <WalletContext.Provider value={value ?? NO_SIGN_IN}>{children}</WalletContext.Provider>;
}

/** The wallet of the user, or the signed-out state. */
export function useWallet(): WalletState {
  return useContext(WalletContext);
}
