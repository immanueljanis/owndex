import type { WalletState } from "./wallet.tsx";

/** The parts of a Privy linked account that pick the wallet. Privy marks its embedded wallets with the client type `privy` or `privy-v2`. */
export type LinkedAccount = { type: string; address?: string; chainType?: string; walletClientType?: string };

/**
 * What the Privy SDK knows at one moment. `ready` is true when the SDK and its Solana wallet list are both loaded.
 * `failed` is true when the SDK could not start, for example when the app id is wrong or the origin is not allowed,
 * or when it was not ready after `READY_TIMEOUT_MS`. `wallets` are the Solana wallets connected in this browser.
 */
export type PrivySnapshot<W extends { address: string }> = {
  ready: boolean;
  failed: boolean;
  authenticated: boolean;
  accounts: LinkedAccount[];
  wallets: W[];
};

/** The Privy calls behind the wallet actions. `fund` and `exportKey` open Privy modals and reject when the user closes them. `reload` reloads the page. */
export type PrivyActions<W> = {
  login(): void;
  logout(): Promise<void>;
  sign(wallet: W, tx: Uint8Array): Promise<Uint8Array>;
  fund(address: string): Promise<unknown>;
  exportKey(address: string): Promise<void>;
  reload(): void;
};

/** The error of `signTransaction` when the wallet of the user is not connected in this browser, or Phantom shows another account. */
export const NOT_CONNECTED = "Your wallet is not connected. Open it, connect it again and try again.";

/** How long the app waits for the Privy SDK to be ready before it says that sign-in is unavailable. */
export const READY_TIMEOUT_MS = 10_000;

/** The length of a Privy app id. `PrivyProvider` throws during render for an id of any other length. */
const APP_ID_LENGTH = 25;

/** The trimmed Privy app id, or null when it is missing or not 25 characters long. */
export function privyAppId(raw: string | undefined): string | null {
  const id = raw?.trim() ?? "";
  return id.length === APP_ID_LENGTH ? id : null;
}

/** Whether the Privy SDK can start on this page. `PrivyProvider` throws during render on an `http:` page that is not `localhost` or `127.0.0.1`. */
export function privyOriginAllowed({ protocol, hostname }: { protocol: string; hostname: string }): boolean {
  return protocol === "https:" || hostname === "localhost" || hostname === "127.0.0.1";
}

/** Reloads the page. It is the way forward when the sign-in service is unavailable. */
export const reloadPage = () => window.location.reload();

const nothing = () => {};

/** Signed out with every action empty. The other states fill in what they can do. */
const OUT: WalletState = {
  ready: true,
  canSignIn: false,
  address: null,
  via: null,
  issue: null,
  signIn: nothing,
  signOut: nothing,
  retry: nothing,
  signTransaction: () => Promise.reject(new Error("not signed in")),
  fund: nothing,
  exportWallet: nothing,
};

/** The state while the Privy SDK loads. Sign-in waits for it, so `signIn` does nothing. */
export const LOADING: WalletState = { ...OUT, ready: false };

/** The state when the Privy SDK failed, threw, or was not ready in time. `retry` calls `reload`. */
export function unavailable(reload: () => void): WalletState {
  return { ...OUT, issue: "unavailable", retry: reload };
}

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
 * A failed SDK gives the unavailable state. While the SDK loads, sign-in waits.
 * A signed-in user without a Solana wallet yet is not ready, because Privy is still making the embedded wallet.
 * `signTransaction` signs with the connected wallet of the active address only and never sends the transaction.
 * `fund` and `exportWallet` ignore a closed modal. `exportWallet` does nothing for Phantom, which keeps its own key.
 */
export function toWalletState<W extends { address: string }>(snap: PrivySnapshot<W>, act: PrivyActions<W>): WalletState {
  if (snap.failed) return unavailable(act.reload);
  if (!snap.ready) return LOADING;
  if (!snap.authenticated) return { ...OUT, canSignIn: true, signIn: act.login };
  const signOut = () => void act.logout().catch(nothing);
  const active = activeWallet(snap.accounts);
  if (!active) return { ...LOADING, signOut };
  const { address, via } = active;
  return {
    ...OUT,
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
