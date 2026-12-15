import { AppError } from "./http.ts";
import { cached } from "./cache.ts";
import { intEnv, optionalEnv } from "./env.ts";
import type { Fetch } from "./cg.ts";
import { isRecord, toText } from "./parse.ts";
import { enforceBudget } from "./rate-limit.ts";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/**
 * The USD limits of one buy, which `parseUsd` checks for `/api/best` and `/api/swap/order`. `/api/brand/{id}` sends them as `order`
 * so the client checks the amount box with the same values. `MIN_USD` is also the smallest part of a holding that `/api/wallet/{address}` offers to sell.
 */
export const MIN_USD = 1;
export const MAX_USD = 10000;
export const USDC_UNITS = 1e6;
const USD_TEXT = /^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/;

/**
 * Turns a USD buy amount into raw USDC units (6 decimals), rounded to the nearest unit.
 * The one home of the buy limits: under 1 USD throws AMOUNT_TOO_SMALL; over 10000 USD or not a finite number throws
 * INVALID_INPUT.
 */
function toRawUsdc(usd: number): bigint {
  if (!Number.isFinite(usd)) throw new AppError("INVALID_INPUT", "usd must be a number");
  if (usd < MIN_USD) throw new AppError("AMOUNT_TOO_SMALL", `usd must be at least ${MIN_USD}`);
  if (usd > MAX_USD) throw new AppError("INVALID_INPUT", `usd must be at most ${MAX_USD}`);
  return BigInt(Math.round(usd * USDC_UNITS));
}

/**
 * Turns the text of a USD amount into raw USDC units. The text must be a plain decimal: digits without a leading zero
 * (`0` alone is allowed), then at most 6 decimals after a dot. Any other text, such as `1e1`, `0x10`, `.5`, `5.`, a sign,
 * a space or an empty text, throws INVALID_INPUT. The value then goes through `toRawUsdc`, so its limits apply:
 * under 1 USD throws AMOUNT_TOO_SMALL and over 10000 USD throws INVALID_INPUT.
 * The error message names `field`, the name of the input in the request body or query.
 */
export function parseUsd(text: string, field = "usd"): bigint {
  if (!USD_TEXT.test(text)) throw new AppError("INVALID_INPUT", `${field} must be a USD amount with at most 6 decimals`);
  return toRawUsdc(Number(text));
}

const BASE_URL = "https://api.jup.ag/swap/v2";
const TIMEOUT_MS = 8000;
const EXECUTE_TIMEOUT_MS = 40000;
const QUOTE_TTL_MS = 20000;
const DEFAULT_QUOTE_MINUTE_CAP = 40;
const NO_ROUTE_ERROR = "Failed to get quotes";
const NO_KEY_WARNING = "jupiter: JUPITER_API_KEY is not set, so Jupiter allows about 30 calls a minute for the whole server";

/**
 * A sponsored order is always built by Metis: a payer disables Dflow and OKX, and Owndex excludes JupiterZ.
 * A quote has no payer, so it excludes all three, which keeps the quoted price the price the order can reach.
 */
const QUOTE_EXCLUDED_ROUTERS = "jupiterz,dflow,okx";
const ORDER_EXCLUDED_ROUTERS = "jupiterz";
const ORDER_ROUTER = "metis";

/**
 * `priceImpactPct` is Jupiter's `priceImpact` in percent: negative when the output is worth less than the input.
 * It is null when the response has no such field.
 */
export type Quote = { inAmount: bigint; outAmount: bigint; priceImpactPct: number | null; routeLabels: string[] };

export type Order = { transaction: string; requestId: string; outAmount: bigint; lastValidBlockHeight: number; router: string };

export type ExecuteResult = { status: "Success" | "Failed"; signature: string | null; code: number; error: string | null };

type Reply = { ok: boolean; status: number; body: unknown };

function upstream(message: string): AppError {
  return new AppError("UPSTREAM_ERROR", message);
}

function failure(reply: Reply): AppError {
  return upstream(`Jupiter request failed (${reply.status})`);
}

function badResponse(): AppError {
  return upstream("Jupiter response was not valid");
}

function toAmount(value: unknown): bigint {
  if (typeof value !== "string" || !/^\d+$/.test(value)) throw badResponse();
  return BigInt(value);
}

let warnedWithoutKey = false;

/**
 * Logs one warning, once for the process, when a Jupiter call runs in production without `JUPITER_API_KEY`, because Jupiter then allows about
 * 30 calls a minute for the whole server and the brand probes alone can use that. It runs at the first Jupiter call, not at start,
 * because the Next.js start hook would need a read of the environment outside `packages/core/env.ts`.
 */
function warnOnceWithoutKey(): void {
  if (warnedWithoutKey || optionalEnv("NODE_ENV") !== "production") return;
  warnedWithoutKey = true;
  console.warn(NO_KEY_WARNING);
}

/**
 * Sends one request to Jupiter Swap V2 and returns the status and the parsed JSON body.
 * The body is null when it is not JSON, which is the case for the gateway's 429 text.
 * The `x-api-key` header is sent only when `JUPITER_API_KEY` is set, and never goes in the URL.
 * A network failure or a timeout maps to UPSTREAM_ERROR with fixed text, without the URL.
 */
async function call(path: string, init: RequestInit, doFetch: Fetch, timeoutMs = TIMEOUT_MS): Promise<Reply> {
  const apiKey = optionalEnv("JUPITER_API_KEY");
  if (!apiKey) warnOnceWithoutKey();
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (apiKey) headers["x-api-key"] = apiKey;
  let res: Response;
  try {
    res = await doFetch(`${BASE_URL}${path}`, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw upstream("Jupiter request failed");
  }
  const body: unknown = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, body };
}

function recordBody(reply: Reply): Record<string, unknown> {
  if (!reply.ok) throw failure(reply);
  if (!isRecord(reply.body)) throw badResponse();
  return reply.body;
}

function isInsufficientFunds(body: Record<string, unknown>): boolean {
  const texts = [body.error, body.errorMessage];
  return body.errorCode === 1 || texts.some((text) => typeof text === "string" && /insufficient funds/i.test(text));
}

function isNoRoute(reply: Reply): boolean {
  return reply.status === 400 && isRecord(reply.body) && reply.body.error === NO_ROUTE_ERROR;
}

function toQuote(body: Record<string, unknown>): Quote {
  const impact = body.priceImpact;
  const steps = Array.isArray(body.routePlan) ? body.routePlan : [];
  const labels = steps.map((step) => (isRecord(step) && isRecord(step.swapInfo) ? step.swapInfo.label : undefined));
  return {
    inAmount: toAmount(body.inAmount),
    outAmount: toAmount(body.outAmount),
    priceImpactPct: typeof impact === "number" && Number.isFinite(impact) ? impact : null,
    routeLabels: labels.filter((label): label is string => typeof label === "string"),
  };
}

/**
 * Asks Jupiter for the best swap price without building a transaction, so no taker is sent.
 * Returns null when Jupiter has no route for the pair, which is a 400 with the error "Failed to get quotes".
 * Any other failure, such as 429, 5xx, another 400 or a malformed body, throws UPSTREAM_ERROR.
 * The result, including null, is cached for 20 seconds by its parameters.
 * Each call that reaches Jupiter (not a cache hit) spends one unit of a budget of `JUPITER_QUOTE_MINUTE_CAP` calls per minute for the whole
 * process (default 40), so read routes cannot use the whole Jupiter limit and starve the swap orders. A used-up budget throws BUSY and sends
 * nothing. `getOrder` and `execute` have no such budget.
 * Expired entries are pruned once the shared cache holds more than 5000 keys, so a user-chosen amount cannot grow it
 * for ever.
 */
export function quote(
  p: { inputMint: string; outputMint: string; amount: bigint },
  deps: { fetch?: Fetch } = {},
): Promise<Quote | null> {
  const query = new URLSearchParams({
    inputMint: p.inputMint,
    outputMint: p.outputMint,
    amount: String(p.amount),
    excludeRouters: QUOTE_EXCLUDED_ROUTERS,
  });
  const doFetch = deps.fetch ?? fetch;
  return cached(`jupiter-quote:${query}`, QUOTE_TTL_MS, async () => {
    await enforceBudget("jupiter-quote", intEnv("JUPITER_QUOTE_MINUTE_CAP", DEFAULT_QUOTE_MINUTE_CAP), 60000);
    const reply = await call(`/order?${query}`, {}, doFetch);
    if (isNoRoute(reply)) return null;
    return toQuote(recordBody(reply));
  });
}

/**
 * Builds an unsigned swap transaction where `taker` pays the input and `payer` pays the network fees.
 * Never cached, because every order has its own request id and block height.
 * No route throws NO_ROUTE and logs one line that names the stock mint, without any Jupiter text: a payer order that answers
 * "Failed to get quotes" can mean that the fee wallet holds too little SOL, which a quote without a payer does not show.
 * An empty transaction throws INSUFFICIENT_FUNDS when Jupiter reports errorCode 1 or an
 * "Insufficient funds" message, which means the taker cannot fund the swap, and NO_ROUTE in every other case.
 * A router other than Metis, or a missing field, throws UPSTREAM_ERROR.
 */
export async function getOrder(
  p: { inputMint: string; outputMint: string; amount: bigint; taker: string; payer: string },
  deps: { fetch?: Fetch } = {},
): Promise<Order> {
  const query = new URLSearchParams({
    inputMint: p.inputMint,
    outputMint: p.outputMint,
    amount: String(p.amount),
    taker: p.taker,
    payer: p.payer,
    excludeRouters: ORDER_EXCLUDED_ROUTERS,
  });
  const reply = await call(`/order?${query}`, {}, deps.fetch ?? fetch);
  if (isNoRoute(reply)) {
    const stockMint = p.inputMint === USDC_MINT ? p.outputMint : p.inputMint;
    console.error(`jupiter: no quote for a payer order, mint ${stockMint}; check fee wallet SOL balance`);
    throw new AppError("NO_ROUTE", "Jupiter has no route for this swap");
  }
  const body = recordBody(reply);
  if (body.transaction === null || body.transaction === "") {
    if (isInsufficientFunds(body)) throw new AppError("INSUFFICIENT_FUNDS", "Not enough balance for this swap");
    throw new AppError("NO_ROUTE", "Jupiter returned no transaction");
  }
  if (body.router !== ORDER_ROUTER) throw upstream("Jupiter chose an unsupported router");
  const requestId = toText(body.requestId);
  const transaction = toText(body.transaction);
  const lastValidBlockHeight = Number(body.lastValidBlockHeight);
  if (!requestId || !transaction || !Number.isSafeInteger(lastValidBlockHeight) || lastValidBlockHeight <= 0) throw badResponse();
  return { transaction, requestId, outAmount: toAmount(body.outAmount), lastValidBlockHeight, router: ORDER_ROUTER };
}

/**
 * Sends a signed order transaction to Jupiter, which lands it and waits for the result.
 * A failed swap is a normal answer: it returns status "Failed" with Jupiter's code, and so does a 4xx that carries a
 * code. Only an integer code of 0 or below counts as a Jupiter result code. A gateway error such as { code: 401 } is
 * not a swap result.
 * 429, 5xx, a network failure or a body without such a code throw UPSTREAM_ERROR, because the outcome is then unknown.
 */
export async function execute(
  p: { signedTransaction: string; requestId: string },
  deps: { fetch?: Fetch } = {},
): Promise<ExecuteResult> {
  const init: RequestInit = {
    method: "POST",
    body: JSON.stringify({ signedTransaction: p.signedTransaction, requestId: p.requestId }),
  };
  const reply = await call("/execute", init, deps.fetch ?? fetch, EXECUTE_TIMEOUT_MS);
  const body = reply.body;
  if (reply.status === 429 || reply.status >= 500) throw failure(reply);
  if (!isRecord(body) || typeof body.code !== "number" || !Number.isInteger(body.code) || body.code > 0) {
    throw reply.ok ? badResponse() : failure(reply);
  }
  return {
    status: body.status === "Success" ? "Success" : "Failed",
    signature: toText(body.signature),
    code: body.code,
    error: toText(body.error),
  };
}
