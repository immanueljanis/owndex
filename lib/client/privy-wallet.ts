import { getTransactionDecoder } from "@solana/kit";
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

/**
 * The Privy calls behind the wallet actions. `current` gives the latest snapshot, also to a state that was made from an older one.
 * `fund` and `exportKey` open Privy modals and reject when the user closes them. `reload` reloads the page.
 */
export type PrivyActions<W extends { address: string }> = {
  current(): PrivySnapshot<W>;
  login(): void;
  logout(): Promise<void>;
  sign(wallet: W, tx: Uint8Array): Promise<Uint8Array>;
  fund(address: string): Promise<unknown>;
  exportKey(address: string): Promise<void>;
  reload(): void;
};

/** The error of `signTransaction` when the wallet of the user is not connected in this browser, or Phantom shows another account. */
export const NOT_CONNECTED = "Your wallet is not connected. Open it, connect it again and try again.";

/** The errors of `signTransaction`. Each one stops before the transaction can be sent. */
export const SIGN_ERROR = {
  signedOut: "You are signed out. Sign in and try again.",
  changed: "Your wallet changed. Check the Wallet tab and try again.",
  unreadable: "This transaction could not be read.",
  notSigner: "This transaction is not for your wallet.",
  unsigned: "Your wallet did not sign the transaction. Try again.",
};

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
  signTransaction: () => Promise.reject(new Error(SIGN_ERROR.signedOut)),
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

/** The wallet of a snapshot: signed out, signed in without a Solana wallet yet, or the active wallet and its connected signer, if any. */
type Picked<W> = { kind: "out" } | { kind: "none" } | { kind: "wallet"; address: string; via: "google" | "phantom"; signer: W | null };

function pick<W extends { address: string }>(snap: PrivySnapshot<W>): Picked<W> {
  if (snap.failed || !snap.ready || !snap.authenticated) return { kind: "out" };
  const active = activeWallet(snap.accounts);
  if (!active) return { kind: "none" };
  return { kind: "wallet", ...active, signer: snap.wallets.find((w) => w.address === active.address) ?? null };
}

/** The signature slots of a serialized transaction, keyed by the address of each required signer, or null when the bytes are not a transaction. */
function signatureSlots(tx: Uint8Array): Readonly<Record<string, Uint8Array | null>> | null {
  try {
    return getTransactionDecoder().decode(tx).signatures;
  } catch {
    return null;
  }
}

/**
 * Signs `tx` for `address`, and checks the latest snapshot at call time, because a caller can keep a state across an await.
 * It refuses when the user signed out or the active wallet is no longer `address`, and when `address` is not a required signer.
 * The embedded wallet returns the transaction unchanged when the address is not a signer, so it also refuses an empty signature slot.
 */
async function signFor<W extends { address: string }>(act: PrivyActions<W>, address: string, tx: Uint8Array): Promise<Uint8Array> {
  const now = pick(act.current());
  if (now.kind === "out") throw new Error(SIGN_ERROR.signedOut);
  if (now.kind !== "wallet" || now.address !== address) throw new Error(SIGN_ERROR.changed);
  if (!now.signer) throw new Error(NOT_CONNECTED);
  const before = signatureSlots(tx);
  if (!before) throw new Error(SIGN_ERROR.unreadable);
  if (!Object.hasOwn(before, address)) throw new Error(SIGN_ERROR.notSigner);
  const signed = await act.sign(now.signer, tx);
  if (!signatureSlots(signed)?.[address]) throw new Error(SIGN_ERROR.unsigned);
  return signed;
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
  const picked = pick(snap);
  if (picked.kind === "out") return { ...OUT, canSignIn: true, signIn: act.login };
  const signOut = () => void act.logout().catch(nothing);
  if (picked.kind === "none") return { ...LOADING, signOut };
  const { address, via } = picked;
  return {
    ...OUT,
    address,
    via,
    signOut,
    signTransaction: (tx) => signFor(act, address, tx),
    fund: () => void act.fund(address).catch(nothing),
    exportWallet: via === "google" ? () => void act.exportKey(address).catch(nothing) : nothing,
  };
}
