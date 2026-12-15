import type { ErrorCode } from "@owndex/core/http.ts";

/** An error the browser can show. `NETWORK` means the request never reached the server or got no JSON body. */
export type ApiError = { code: ErrorCode | "NETWORK"; message: string; status: number };

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

/** Plain words for each server error code. The UI shows these, never the server message. */
export const MESSAGES: Record<ErrorCode | "NETWORK", string> = {
  INVALID_INPUT: "Something in that request looks wrong. Check it and try again.",
  NOT_FOUND: "We could not find that company.",
  UNKNOWN_MINT: "This stock is not one Owndex can trade.",
  AMOUNT_TOO_SMALL: "That amount is below the smallest amount you can trade.",
  NO_ROUTE: "This stock cannot be bought or sold on Solana right now.",
  SPONSOR_LIMIT: "Owndex cannot pay the network fee for more orders right now. Wait a few minutes and try again. If it still fails, try again tomorrow.",
  RATE_LIMITED: "Too many tries in a short time. Wait a minute and try again.",
  GUARD_REJECTED: "We could not prepare this order safely. No money moved.",
  ORDER_NOT_FOUND: "This order is no longer known. No money moved.",
  ORDER_EXPIRED: "The order expired before it was sent. No money moved.",
  TX_MISMATCH: "The signed order does not match. No money moved.",
  INSUFFICIENT_FUNDS: "You do not have enough for this order.",
  FORBIDDEN: "This request is not allowed.",
  UPSTREAM_ERROR: "A data source is not answering. Try again in a moment.",
  OUTCOME_UNKNOWN: "We are still checking if your order went through.",
  SWAP_PENDING: "Another order from your wallet is still running. Wait for it to finish.",
  BUSY: "Owndex is busy right now. Try again in a few minutes.",
  CONFIG_MISSING: "This part of Owndex is not set up yet.",
  INTERNAL: "Something went wrong on our side. Try again.",
  NETWORK: "We could not reach Owndex. Check your connection and try again.",
};

const CODES = new Set(Object.keys(MESSAGES));

function errorOf(body: unknown, status: number): ApiError {
  const raw = (body as { error?: { code?: unknown } } | null)?.error?.code;
  const code = typeof raw === "string" && CODES.has(raw) ? (raw as ErrorCode) : status >= 500 ? "UPSTREAM_ERROR" : "INTERNAL";
  return { code, message: MESSAGES[code], status };
}

/**
 * Calls an Owndex API route and never throws.
 * A JSON error body keeps its code. A body that is not JSON becomes `NETWORK` when the request failed, or
 * `UPSTREAM_ERROR` for a 5xx answer.
 */
export async function api<T>(path: string, init?: RequestInit, fetcher: typeof fetch = fetch): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetcher(path, init);
  } catch {
    return { ok: false, error: { code: "NETWORK", message: MESSAGES.NETWORK, status: 0 } };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    if (res.ok || res.status < 500) return { ok: false, error: { code: "NETWORK", message: MESSAGES.NETWORK, status: res.status } };
  }
  if (!res.ok) return { ok: false, error: errorOf(body, res.status) };
  return { ok: true, data: body as T };
}

/** POSTs a JSON body through {@link api}. An aborted `signal` stops the request, which then reads as `NETWORK`. */
export function post<T>(path: string, body: unknown, fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<ApiResult<T>> {
  return api<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal }, fetcher);
}
