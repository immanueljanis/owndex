import { useEffect, useState } from "react";
import type { BestResult } from "@owndex/core/best.ts";
import type { BrandResponse } from "@owndex/core/brand.ts";
import type { MarketView } from "@owndex/core/market.ts";
import type { CompanyProfile } from "@owndex/core/profile.ts";
import type { WalletView, Holding } from "@owndex/core/wallet.ts";
import { api, type ApiError } from "../../../lib/api.ts";
import { balancesOf } from "../../../lib/trade.ts";

export type BrandState = { status: "loading" } | { status: "ok"; brand: BrandResponse } | { status: "error"; error: ApiError };

const LOADING: BrandState = { status: "loading" };

/** Loads one brand. `retry` loads it again after an error and shows the loading state while it waits. */
export function useBrand(id: string): { state: BrandState; retry(): void } {
  const [state, setState] = useState<BrandState>(LOADING);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    api<BrandResponse>(`/api/brand/${encodeURIComponent(id)}`).then((r) => {
      if (live) setState(r.ok ? { status: "ok", brand: r.data } : { status: "error", error: r.error });
    });
    return () => {
      live = false;
    };
  }, [id, attempt]);
  return {
    state,
    retry: () => {
      setState(LOADING);
      setAttempt((n) => n + 1);
    },
  };
}

/** Data that is extra to the page: loading, loaded, or `none` after any error, when the page shows the rest without it. */
export type Extra<T> = { status: "loading" } | { status: "ok"; data: T } | { status: "none" };

export type ProfileState = Extra<CompanyProfile>;
export type MarketState = Extra<MarketView>;

/** Loads extra data from one API path once. Any error gives `none`. */
function useExtra<T>(path: string): Extra<T> {
  const [state, setState] = useState<Extra<T>>({ status: "loading" });
  useEffect(() => {
    let live = true;
    api<T>(path).then((r) => {
      if (live) setState(r.ok ? { status: "ok", data: r.data } : { status: "none" });
    });
    return () => {
      live = false;
    };
  }, [path]);
  return state;
}

/** The company profile of a brand from `/api/profile/{id}`. */
export function useProfile(id: string): ProfileState {
  return useExtra<CompanyProfile>(`/api/profile/${encodeURIComponent(id)}`);
}

/** The market data of a brand from `/api/market/{id}`: the price context, the versions, the adoption and the trades of today. */
export function useMarket(id: string): MarketState {
  return useExtra<MarketView>(`/api/market/${encodeURIComponent(id)}`);
}

/** Follows `value` after it stays the same for `ms`. The first value passes at once. */
export function useDebounced<T>(value: T, ms: number): T {
  const [held, setHeld] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setHeld(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return held;
}

/**
 * `best` is the last good answer, kept while a new amount loads, so the page never flashes empty. `at` is the time it arrived,
 * in ms since the epoch. `loading` is true until the answer for the current amount arrives or fails. `error` is the plain message
 * of the last failure.
 */
export type BestState = { best: BestResult | null; at: number; loading: boolean; error: string | null; retry(): void };

type BestSlot = { best: BestResult | null; at: number; error: string | null; settled: number | null };

/**
 * Asks `/api/best` for the amount, 400 ms after the user stops typing. It asks only when `enabled` and the amount is valid.
 * A late answer for an old amount is dropped. `retry` asks again for the current amount after a failure.
 */
export function useBest(id: string, enabled: boolean, usd: number | null): BestState {
  const wanted = enabled ? usd : null;
  const debounced = useDebounced(wanted, 400);
  const [slot, setSlot] = useState<BestSlot>({ best: null, at: 0, error: null, settled: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (debounced === null) return;
    let live = true;
    api<BestResult>(`/api/best/${encodeURIComponent(id)}?usd=${debounced}`).then((r) => {
      if (!live) return;
      setSlot((s) => (r.ok ? { best: r.data, at: Date.now(), error: null, settled: debounced } : { ...s, error: r.error.message, settled: debounced }));
    });
    return () => {
      live = false;
    };
  }, [id, debounced, attempt]);
  return {
    best: slot.best,
    at: slot.at,
    loading: wanted !== null && slot.settled !== wanted,
    error: slot.error,
    retry: () => {
      setSlot((s) => ({ ...s, error: null, settled: null }));
      setAttempt((n) => n + 1);
    },
  };
}

/** The server keeps a wallet answer for 30 seconds. A reload asks once more just after that time, so a new trade shows. */
const WALLET_FRESH_MS = 31000;

/**
 * The holding of the wallet in this brand, or null when signed out, when it holds none, or while it loads.
 * The server lists only holdings with a balance, most valuable first, so the first one of the brand is the one to sell.
 * `reload` asks for the wallet now and again after `WALLET_FRESH_MS`, as after a trade. `updating` is true from `reload` until a
 * wallet answer shows other balances in this brand than before the reload, or until the later answer arrives. Until then the
 * holding can still show the balance from before the trade.
 */
export function useHolding(address: string | null, rwaId: string): { holding: Holding | null; reload(): void; updating: boolean } {
  const [wallet, setWallet] = useState<WalletView | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [before, setBefore] = useState<string | null>(null);
  useEffect(() => {
    if (!address) return;
    let live = true;
    const load = (last: boolean) =>
      api<WalletView>(`/api/wallet/${encodeURIComponent(address)}`).then((r) => {
        if (!live) return;
        setWallet(r.ok ? r.data : null);
        if (last) setBefore(null);
      });
    void load(false);
    const later = attempt > 0 ? setTimeout(() => void load(true), WALLET_FRESH_MS) : undefined;
    return () => {
      live = false;
      clearTimeout(later);
    };
  }, [address, attempt]);
  const mine = wallet?.address === address ? wallet : null;
  return {
    holding: mine?.holdings.find((h) => h.rwaId === rwaId) ?? null,
    updating: before !== null && balancesOf(mine?.holdings ?? [], rwaId) === before,
    reload: () => {
      setBefore(balancesOf(mine?.holdings ?? [], rwaId));
      setAttempt((n) => n + 1);
    },
  };
}
