import type { BestResult } from "../../../lib/best.ts";
import type { Holding } from "../../../lib/wallet.ts";
import { useWallet } from "../../../lib/client/wallet.tsx";

/**
 * What the order panel can ask for. `usd` is an amount inside the buy limits that `/api/brand/{id}` sends, and `best` is the answer for that same amount,
 * with a best pick. `fraction` is the `fraction` of one of the `sellOptions` of `holding`.
 */
export type Trade = {
  signedIn: boolean;
  onBuy(usd: number, best: BestResult): void;
  onSell(fraction: number, holding: Holding): void;
};

/**
 * The buy and sell actions of the brand page. For now a signed-out user is asked to sign in and a signed-in user gets no action.
 * The order flow replaces the bodies here and keeps this signature.
 */
export function useTrade(): Trade {
  const wallet = useWallet();
  const signedIn = wallet.address !== null;
  const needSignIn = () => {
    if (!signedIn) wallet.signIn();
  };
  return { signedIn, onBuy: needSignIn, onSell: needSignIn };
}
