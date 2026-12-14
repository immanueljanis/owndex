"use client";

import type { ReactNode } from "react";
import { useWallet } from "../../lib/client/wallet.tsx";

/** The label of a sign-in control when the app has no sign-in service. */
export const NO_SIGN_IN_LABEL = "Sign-in is not set up";

/** A button that opens the sign-in. When the app has no sign-in service, it is disabled and says so. */
export function SignInButton({ className, children }: { className?: string; children: ReactNode }) {
  const { canSignIn, signIn } = useWallet();
  return (
    <button type="button" className={canSignIn ? className : `${className ?? ""} signin-off`} disabled={!canSignIn} onClick={signIn}>
      {canSignIn ? children : NO_SIGN_IN_LABEL}
    </button>
  );
}
