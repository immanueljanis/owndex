import { useEffect, useState } from "react";
import type { WalletView } from "@owndex/core/wallet.ts";
import { api, type ApiResult } from "./api.ts";

/** What the screens know about the holdings of a wallet. `idle` means signed out, so nothing is loaded. */
export type WalletViewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; wallet: WalletView }
  | { status: "error"; message: string };

type Loaded = { address: string; result: ApiResult<WalletView> };

/**
 * Loads `/api/wallet/<address>` and loads it again when the address changes.
 * An answer for an old address never shows for a new one. `reload` clears the answer and asks again.
 */
export function useWalletView(address: string | null): { state: WalletViewState; reload(): void } {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!address) return;
    let live = true;
    void api<WalletView>(`/api/wallet/${encodeURIComponent(address)}`).then((result) => {
      if (live) setLoaded({ address, result });
    });
    return () => {
      live = false;
    };
  }, [address, attempt]);

  const reload = () => {
    setLoaded(null);
    setAttempt((n) => n + 1);
  };

  if (!address) return { state: { status: "idle" }, reload };
  if (!loaded || loaded.address !== address) return { state: { status: "loading" }, reload };
  return {
    state: loaded.result.ok ? { status: "ready", wallet: loaded.result.data } : { status: "error", message: loaded.result.error.message },
    reload,
  };
}
