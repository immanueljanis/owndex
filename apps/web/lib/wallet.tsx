"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * Why the wallet cannot be used now.
 * `not-set-up`: the build has no valid Privy app id. `unavailable`: the sign-in service failed, threw, or did not load in time.
 * The user is signed in for the others. `no-wallet`: no Solana wallet could be made. `phantom-other`: Phantom shows an account that is not the one signed in.
 * `phantom-off`: the signed-in Phantom account is not connected in this browser. `wallet-loading`: the embedded wallet has not loaded in this browser yet.
 */
export type WalletIssue = "not-set-up" | "unavailable" | "no-wallet" | "phantom-other" | "phantom-off" | "wallet-loading";

/**
 * What every screen needs from the signed-in wallet.
 * `ready` is false while the sign-in service loads. Then `canSignIn` is false and `signIn` does nothing.
 * `canSignIn` is true when `signIn` opens the sign-in. `issue` says why the wallet cannot be used, and `retry` is the way forward from it.
 * `address` is the Solana address, or null when signed out. `error` is the last failed sign-out, funding or export, as a sentence for the user.
 * `signTransaction` takes the serialized transaction from `/api/swap/order` and returns it signed by the user. It never sends it.
 * `fund` resolves true when a deposit was sent or confirmed, so the balance can change.
 */
export type WalletState = {
  ready: boolean;
  canSignIn: boolean;
  address: string | null;
  via: "google" | "phantom" | null;
  issue: WalletIssue | null;
  error: string | null;
  signIn(): void;
  signOut(): void;
  retry(): void;
  signTransaction(tx: Uint8Array): Promise<Uint8Array>;
  fund(): Promise<boolean>;
  exportWallet(): void;
};

const nothing = () => {};

/** The state when the build has no Privy app id: signed out, and sign-in is not set up. Every action does nothing. */
export const NO_SIGN_IN: WalletState = {
  ready: true,
  canSignIn: false,
  address: null,
  via: null,
  issue: "not-set-up",
  error: null,
  signIn: nothing,
  signOut: nothing,
  retry: nothing,
  signTransaction: () => Promise.reject(new Error("not signed in")),
  fund: async () => false,
  exportWallet: nothing,
};

const WalletContext = createContext<WalletState>(NO_SIGN_IN);

/** Gives the wallet state to the app. Without `value` the app is signed out and sign-in is not set up. */
export function WalletProvider({ value, children }: { value?: WalletState; children: ReactNode }) {
  return <WalletContext.Provider value={value ?? NO_SIGN_IN}>{children}</WalletContext.Provider>;
}

/** The wallet of the user, or the signed-out state. */
export function useWallet(): WalletState {
  return useContext(WalletContext);
}
