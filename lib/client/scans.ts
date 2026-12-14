import { useSyncExternalStore } from "react";

/** One brand the user found. The scan history lives in this browser only, as the spec says. */
export type Scan = { id: string; symbol: string; name: string; brand: string | null; ts: number };

const KEY = "owndex-scans-v1";
const MAX = 24;
const EVENT = "owndex-scans";
const EMPTY: Scan[] = [];

let cacheRaw: string | null = null;
let cacheList: Scan[] = EMPTY;

function isScan(x: unknown): x is Scan {
  const s = x as Scan;
  return !!s && typeof s.id === "string" && typeof s.symbol === "string" && typeof s.name === "string" && typeof s.ts === "number";
}

/** Reads the scan history, newest first. A broken entry is dropped, never thrown. */
export function readScans(): Scan[] {
  if (typeof localStorage === "undefined") return EMPTY;
  const raw = localStorage.getItem(KEY);
  if (raw === cacheRaw) return cacheList;
  cacheRaw = raw;
  try {
    const parsed = JSON.parse(raw ?? "[]");
    cacheList = Array.isArray(parsed) ? parsed.filter(isScan) : EMPTY;
  } catch {
    cacheList = EMPTY;
  }
  return cacheList;
}

/** Puts a brand first in the history. A brand found again moves to the front. */
export function addScan(scan: Omit<Scan, "ts">): void {
  const next = [{ ...scan, ts: Date.now() }, ...readScans().filter((s) => s.id !== scan.id)].slice(0, MAX);
  localStorage.setItem(KEY, JSON.stringify(next));
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** The scan history as React state. It is empty during the server render. */
export function useScans(): Scan[] {
  return useSyncExternalStore(subscribe, readScans, () => EMPTY);
}
