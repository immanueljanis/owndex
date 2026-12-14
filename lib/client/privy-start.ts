import type { WalletState } from "./wallet.tsx";

/** The error of `signTransaction` for a user who is not signed in. */
export const SIGNED_OUT_ERROR = "You are signed out. Sign in and try again.";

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

/** An action that has nothing to do in this state. */
export const nothing = () => {};

/** Signed out with every action empty. The other states fill in what they can do. */
export const OUT: WalletState = {
  ready: true,
  canSignIn: false,
  address: null,
  via: null,
  issue: null,
  error: null,
  signIn: nothing,
  signOut: nothing,
  retry: nothing,
  signTransaction: () => Promise.reject(new Error(SIGNED_OUT_ERROR)),
  fund: async () => false,
  exportWallet: nothing,
};

/** The state while the Privy SDK loads. Sign-in waits for it, so `signIn` does nothing. */
export const LOADING: WalletState = { ...OUT, ready: false };

/** The state when the Privy SDK failed, threw, or was not ready in time. `retry` calls `reload`. */
export function unavailable(reload: () => void): WalletState {
  return { ...OUT, issue: "unavailable", retry: reload };
}
