import { headers } from "next/headers.js";
import { optionalEnv } from "@owndex/core/env.ts";
import type { Live } from "@owndex/core/landing-view.ts";
import { BRAND } from "@owndex/core/landing-brands.ts";

const LOAD_TIMEOUT_MS = 5000;
const NO_NUMBERS = Object.fromEntries(Object.keys(BRAND).map((key) => [key, null])) as Live;

/** The API service named by `API_ORIGIN`, or this app itself when it serves its own API. */
function apiBase(): string {
  return optionalEnv("API_ORIGIN") ?? `http://127.0.0.1:${optionalEnv("PORT") ?? "3000"}`;
}

/**
 * Reads the landing cards from `/api/landing` at `base`, in one call.
 * The visitor's `x-forwarded-for` goes with the call, so the API counts it against the visitor's own landing limit.
 * Any failure gives a page with no numbers and one log line.
 */
export async function fetchLive(base: string, forwardedFor: string | null, doFetch: typeof fetch = fetch): Promise<Live> {
  try {
    const res = await doFetch(new URL("/api/landing", base), {
      headers: forwardedFor ? { "x-forwarded-for": forwardedFor } : {},
      cache: "no-store",
      signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`API answered ${res.status}`);
    const body: { cards?: Partial<Live> } = await res.json();
    return { ...NO_NUMBERS, ...body.cards };
  } catch (err) {
    console.error("landing: no live numbers", err instanceof Error ? err.message : err);
    return NO_NUMBERS;
  }
}

/** Reads the brands that show live numbers on the landing page. */
export async function loadLive(): Promise<Live> {
  return fetchLive(apiBase(), (await headers()).get("x-forwarded-for"));
}
