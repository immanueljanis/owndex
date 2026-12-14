"use client";

import type { ReactNode } from "react";
import { useWallet, type WalletIssue, type WalletState } from "../../lib/client/wallet.tsx";

/**
 * What the user reads about each wallet issue, and the label of the action that `retry` runs, or null when there is none.
 * `signedIn` is true when the user is signed in with the issue, so the wallet page also offers sign-out.
 */
export const ISSUE_TEXT: Record<WalletIssue, { message: string; action: string | null; signedIn: boolean }> = {
  "not-set-up": { message: "Sign-in is not set up", action: null, signedIn: false },
  unavailable: { message: "Sign-in is unavailable right now.", action: "Retry sign-in", signedIn: false },
  "no-wallet": { message: "Your wallet could not be made.", action: "Try again", signedIn: true },
  "phantom-other": { message: "Phantom is on another account. Switch back or sign in again.", action: "Sign in again", signedIn: true },
  "phantom-off": { message: "Phantom is not connected. Unlock it, or sign in again.", action: "Sign in again", signedIn: true },
  "wallet-loading": { message: "Your wallet has not loaded yet.", action: "Reload", signedIn: true },
};

/**
 * What a sign-in control shows and does for a signed-out user. `label` null keeps the label of the caller.
 * `note` explains the state. `run` is null when the control does nothing now.
 */
export type SignInControl = { label: string | null; note: string | null; run: (() => void) | null };

/**
 * The sign-in control for the wallet state. While sign-in loads, it waits.
 * With an issue it shows its action, with the last failed action or else the issue as the note.
 * When the issue has no action, it says that the app reads without sign-in.
 */
export function signInControl(wallet: WalletState): SignInControl {
  if (!wallet.ready) return { label: "Loading sign-in…", note: null, run: null };
  if (!wallet.issue) return { label: null, note: null, run: wallet.canSignIn ? wallet.signIn : null };
  const { message, action } = ISSUE_TEXT[wallet.issue];
  return action ? { label: action, note: wallet.error ?? message, run: wallet.retry } : { label: message, note: "You can read every answer. Buying needs sign-in.", run: null };
}

/**
 * A button that opens the sign-in. When it can do nothing now, it keeps focus with `aria-disabled` and its label says why,
 * so keyboard users reach the reason.
 */
export function SignInButton({ className, children }: { className?: string; children: ReactNode }) {
  const control = signInControl(useWallet());
  const off = control.run === null;
  return (
    <button type="button" className={off ? `${className ?? ""} signin-off`.trim() : className} aria-disabled={off ? "true" : undefined} onClick={control.run ?? undefined}>
      {control.label ?? children}
    </button>
  );
}
