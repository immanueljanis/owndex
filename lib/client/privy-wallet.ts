import type { WalletState } from "./wallet.tsx";

/** The parts of a Privy linked account that pick the wallet. Privy marks its embedded wallets with the client type `privy` or `privy-v2`. */
export type LinkedAccount = { type: string; address?: string; chainType?: string; walletClientType?: string };

/**
 * What the Privy SDK knows at one moment. `ready` is true when the SDK and its Solana wallet list are both loaded.
 * `failed` is true when the SDK could not start, for example when the app id is wrong or the origin is not allowed.
 * `wallets` are the Solana wallets connected in this browser.
 */
export type PrivySnapshot<W extends { address: string }> = {
  ready: boolean;
  failed: boolean;
  authenticated: boolean;
  accounts: LinkedAccount[];
  wallets: W[];
};

/** The Privy calls behind the wallet actions. `fund` and `exportKey` open Privy modals and reject when the user closes them. */
export type PrivyActions<W> = {
  login(): void;
  logout(): Promise<void>;
  sign(wallet: W, tx: Uint8Array): Promise<Uint8Array>;
  fund(address: string): Promise<unknown>;
  exportKey(address: string): Promise<void>;
};

/** The error of `signTransaction` when the wallet of the user is not connected in this browser, or Phantom shows another account. */
export const NOT_CONNECTED = "Your wallet is not connected. Open it, connect it again and try again.";

const nothing = () => {};

/** The state without sign-in: no Privy app id in the build, or the Privy SDK failed to start. `signIn` does nothing. */
export const NO_SIGN_IN: WalletState = {
  ready: true,
  canSignIn: false,
  address: null,
  via: null,
  signIn: nothing,
  signOut: nothing,
  signTransaction: () => Promise.reject(new Error("not signed in")),
  fund: nothing,
  exportWallet: nothing,
};

/**
 * The Solana wallet of the user: the Privy embedded wallet when there is one (Google sign-in), else the first linked
 * external Solana wallet (Phantom). Ethereum wallets and other accounts are ignored.
 */
export function activeWallet(accounts: LinkedAccount[]): { address: string; via: "google" | "phantom" } | null {
  const solana = accounts.filter((a): a is LinkedAccount & { address: string } => a.type === "wallet" && a.chainType === "solana" && !!a.address);
  const embedded = solana.find((a) => a.walletClientType === "privy" || a.walletClientType === "privy-v2");
  if (embedded) return { address: embedded.address, via: "google" };
  return solana[0] ? { address: solana[0].address, via: "phantom" } : null;
}

/**
 * Maps the Privy state to the `WalletState` of the app.
 * A signed-in user without a Solana wallet yet is not ready, because Privy is still making the embedded wallet.
 * `signTransaction` signs with the connected wallet of the active address only and never sends the transaction.
 * `fund` and `exportWallet` ignore a closed modal. `exportWallet` does nothing for Phantom, which keeps its own key.
 */
export function toWalletState<W extends { address: string }>(snap: PrivySnapshot<W>, act: PrivyActions<W>): WalletState {
  if (snap.failed) return NO_SIGN_IN;
  const base = { ...NO_SIGN_IN, canSignIn: true, signIn: act.login };
  if (!snap.ready) return { ...base, ready: false };
  if (!snap.authenticated) return base;
  const signOut = () => void act.logout().catch(nothing);
  const active = activeWallet(snap.accounts);
  if (!active) return { ...base, ready: false, signOut };
  const { address, via } = active;
  return {
    ...base,
    address,
    via,
    signOut,
    signTransaction: (tx) => {
      const wallet = snap.wallets.find((w) => w.address === address);
      return wallet ? act.sign(wallet, tx) : Promise.reject(new Error(NOT_CONNECTED));
    },
    fund: () => void act.fund(address).catch(nothing),
    exportWallet: via === "google" ? () => void act.exportKey(address).catch(nothing) : nothing,
  };
}
