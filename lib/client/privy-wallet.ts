import { getTransactionDecoder } from "@solana/kit";
import type { WalletIssue, WalletState } from "./wallet.tsx";

/**
 * The parts of a Privy linked account that pick the wallet. `latestVerifiedAt` is the last time the account was used to sign in or link.
 * `userCanSign` and `walletIndex` are set on embedded wallets.
 */
export type LinkedAccount = {
  type: string;
  address?: string;
  chainType?: string;
  walletClientType?: string;
  userCanSign?: boolean;
  walletIndex?: number | null;
  latestVerifiedAt?: Date | null;
};

/** A Solana wallet connected in this browser, as the Privy SDK lists it. `standardWallet.name` is the wallet app, for example `Phantom` or `Privy`. */
export type SolanaWallet = { address: string; standardWallet: { name: string }; disconnect(): Promise<void> };

/**
 * What the Privy SDK knows at one moment. `ready` is true when the SDK and its Solana wallet list are both loaded.
 * `failed` is true when the SDK could not start, for example when the app id is wrong or the origin is not allowed. `accounts` are linked to the user. `wallets` are connected in this browser now.
 * `walletFailed` is true when the app tried to make a Solana wallet for this user and the SDK refused or gave none in `WALLET_TIMEOUT_MS`.
 * `error` is the last failed wallet action as a sentence for the user, or null.
 */
export type PrivySnapshot<W extends SolanaWallet> = {
  ready: boolean;
  failed: boolean;
  authenticated: boolean;
  accounts: LinkedAccount[];
  wallets: W[];
  walletFailed: boolean;
  error: string | null;
};

/**
 * The Privy calls behind the wallet actions. `current` gives the latest snapshot, also to a state that was made from an older one.
 * `login` opens the sign-in once the SDK is ready and the user is signed out, so it also works right after `logout`.
 * `createWallet` asks the SDK for an embedded Solana wallet, and a refusal sets `walletFailed`.
 * `fund` and `exportKey` open Privy modals. `fund` resolves with the status of the deposit, and rejects on an error or when the user closes it.
 * `report` sets the `error` of the next snapshot. `reload` reloads the page.
 */
export type PrivyActions<W extends SolanaWallet> = {
  current(): PrivySnapshot<W>;
  login(): void;
  logout(): Promise<void>;
  createWallet(): void;
  sign(wallet: W, tx: Uint8Array): Promise<Uint8Array>;
  fund(address: string): Promise<{ status: string }>;
  exportKey(address: string): Promise<void>;
  report(message: string | null): void;
  reload(): void;
};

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

/** How long the app waits for the embedded wallet of a signed-in user before it says that the wallet could not be made. */
export const WALLET_TIMEOUT_MS = 30_000;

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

/** The errors that the Privy SDK 3.53.1 rejects with when the user closes a funding screen. Only these are not shown. */
const USER_EXIT = new Set(["User cancelled funding", "User exited flow", "USER_EXITED"]);

/** The statuses of a deposit that was sent or confirmed, so the balance can change. */
const DEPOSITED = new Set(["submitted", "confirmed", "completed"]);

const userExit = (e: unknown) => e instanceof Error && USER_EXIT.has(e.message);

const failure = (action: string, e: unknown) => `${action} did not work: ${e instanceof Error ? e.message : String(e)}`;

/** Signed out with every action empty. The other states fill in what they can do. */
const OUT: WalletState = {
  ready: true,
  canSignIn: false,
  address: null,
  via: null,
  issue: null,
  error: null,
  signIn: nothing,
  signOut: nothing,
  retry: nothing,
  signTransaction: () => Promise.reject(new Error(SIGN_ERROR.signedOut)),
  fund: async () => false,
  exportWallet: nothing,
};

/** The state while the Privy SDK loads. Sign-in waits for it, so `signIn` does nothing. */
export const LOADING: WalletState = { ...OUT, ready: false };

/** The state when the Privy SDK failed, threw, or was not ready in time. `retry` calls `reload`. */
export function unavailable(reload: () => void): WalletState {
  return { ...OUT, issue: "unavailable", retry: reload };
}

type SolanaAccount = LinkedAccount & { address: string };

const solanaAccounts = (accounts: LinkedAccount[]) => accounts.filter((a): a is SolanaAccount => a.type === "wallet" && a.chainType === "solana" && !!a.address);

const verifiedAt = (a: LinkedAccount) => a.latestVerifiedAt?.getTime() ?? -1;

/** The client type of a connected wallet, made from its name as the SDK does it: `Phantom` gives `phantom`, and the embedded wallet gives `privy`. */
const clientType = (w: SolanaWallet) => w.standardWallet.name.toLowerCase().split(" ").join("_");

/**
 * The embedded Solana wallet of the user, by the rule of the SDK: client type `privy`, and `userCanSign` not false.
 * With more than one, the lowest `walletIndex` wins. `privy-v2` is a recovery method, not a client type, so it does not count.
 */
export function embeddedWallet(accounts: LinkedAccount[]): SolanaAccount | null {
  const embedded = solanaAccounts(accounts).filter((a) => a.walletClientType === "privy" && a.userCanSign !== false);
  return embedded.sort((a, b) => (a.walletIndex ?? 0) - (b.walletIndex ?? 0))[0] ?? null;
}

/**
 * Whether the current sign-in used Phantom. The SDK sets `latestVerifiedAt` on the account of each sign-in, so the newer of the Google account
 * and the linked Phantom wallets decides. Without dates, a connected linked Phantom wins, else the embedded wallet.
 */
function signedInWithPhantom(accounts: LinkedAccount[], phantoms: SolanaAccount[], connected: (address: string) => boolean, hasEmbedded: boolean): boolean {
  if (phantoms.length === 0) return false;
  const lastGoogle = Math.max(-1, ...accounts.filter((a) => a.type === "google_oauth").map(verifiedAt));
  const lastPhantom = Math.max(-1, ...phantoms.map(verifiedAt));
  if (lastGoogle >= 0 || lastPhantom >= 0) return lastPhantom > lastGoogle;
  return !hasEmbedded || phantoms.some((p) => connected(p.address));
}

/** The wallet of a snapshot: signed out, signed in without a Solana wallet, a wallet that cannot sign now, or the active wallet and its connected signer. */
type Picked<W> = { kind: "out" } | { kind: "none" } | { kind: "issue"; issue: WalletIssue } | { kind: "wallet"; address: string; via: "google" | "phantom"; signer: W };

/**
 * Picks the wallet of the current sign-in. A Phantom sign-in uses a linked Phantom wallet that is also connected now, the newest first.
 * When Phantom shows an account that is not linked, the issue is `phantom-other`, and when no Phantom is connected, `phantom-off`.
 * A Google sign-in uses the embedded wallet, and `wallet-loading` while it is not in the connected list yet.
 */
function pick<W extends SolanaWallet>(snap: PrivySnapshot<W>): Picked<W> {
  if (snap.failed || !snap.ready || !snap.authenticated) return { kind: "out" };
  const connected = (address: string) => snap.wallets.find((w) => w.address === address);
  const embedded = embeddedWallet(snap.accounts);
  const phantoms = solanaAccounts(snap.accounts)
    .filter((a) => a.walletClientType === "phantom")
    .sort((a, b) => verifiedAt(b) - verifiedAt(a));
  if (signedInWithPhantom(snap.accounts, phantoms, (address) => connected(address) !== undefined, embedded !== null)) {
    for (const { address } of phantoms) {
      const signer = connected(address);
      if (signer) return { kind: "wallet", address, via: "phantom", signer };
    }
    return { kind: "issue", issue: snap.wallets.some((w) => clientType(w) === "phantom") ? "phantom-other" : "phantom-off" };
  }
  if (!embedded) return { kind: "none" };
  const signer = connected(embedded.address);
  return signer ? { kind: "wallet", address: embedded.address, via: "google", signer } : { kind: "issue", issue: "wallet-loading" };
}

/** Whether the user is signed in on a ready SDK and the current sign-in has no Solana wallet, so the app must make one. */
export function needsWallet<W extends SolanaWallet>(snap: PrivySnapshot<W>): boolean {
  return pick(snap).kind === "none";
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
async function signFor<W extends SolanaWallet>(act: PrivyActions<W>, address: string, tx: Uint8Array): Promise<Uint8Array> {
  const now = pick(act.current());
  if (now.kind === "out") throw new Error(SIGN_ERROR.signedOut);
  if (now.kind !== "wallet" || now.address !== address) throw new Error(SIGN_ERROR.changed);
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
 * A signed-in user without a Solana wallet yet is not ready, because a wallet is being made. When that failed, the issue is `no-wallet`,
 * sign-out works, and `retry` asks for the wallet again.
 * A wallet that cannot sign now gives its issue and no address. `retry` reloads the page for `wallet-loading`, and else signs out and opens the sign-in.
 * `signTransaction` signs with the connected wallet of the active address only and never sends the transaction.
 * Sign-out ends the Privy session, then disconnects the connected external wallets. Phantom may ignore that, so `signTransaction` checks the wallet itself.
 * A failed sign-out, funding or export sets `error`. A closed funding screen does not. `fund` resolves true when a deposit was sent or confirmed.
 * `exportWallet` does nothing for Phantom, which keeps its own key.
 */
export function toWalletState<W extends SolanaWallet>(snap: PrivySnapshot<W>, act: PrivyActions<W>): WalletState {
  if (snap.failed) return unavailable(act.reload);
  if (!snap.ready) return LOADING;
  const base = { ...OUT, error: snap.error };
  const picked = pick(snap);
  if (picked.kind === "out") return { ...base, canSignIn: true, signIn: act.login };
  const leave = (then: () => void) => () => {
    act.report(null);
    const external = act.current().wallets.filter((w) => clientType(w) !== "privy");
    act.logout().then(
      () => {
        for (const w of external) void w.disconnect().catch(nothing);
        then();
      },
      (e) => act.report(failure("Sign-out", e)),
    );
  };
  const signOut = leave(nothing);
  if (picked.kind === "none") return snap.walletFailed ? { ...base, issue: "no-wallet", signOut, retry: act.createWallet } : { ...LOADING, signOut };
  if (picked.kind === "issue") return { ...base, issue: picked.issue, signOut, retry: picked.issue === "wallet-loading" ? act.reload : leave(act.login) };
  const { address, via } = picked;
  return {
    ...base,
    address,
    via,
    signOut,
    signTransaction: (tx) => signFor(act, address, tx),
    fund: async () => {
      act.report(null);
      try {
        return DEPOSITED.has((await act.fund(address)).status);
      } catch (e) {
        if (!userExit(e)) act.report(failure("Add USDC", e));
        return false;
      }
    },
    exportWallet:
      via === "google"
        ? () => {
            act.report(null);
            act.exportKey(address).catch((e) => !userExit(e) && act.report(failure("Export", e)));
          }
        : nothing,
  };
}
