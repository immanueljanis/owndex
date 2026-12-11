import { createPublicKey, verify } from "node:crypto";
import { PublicKey, VersionedTransaction, type Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { AppError } from "./http.ts";
import { intEnv } from "./env.ts";
import { checkPayerLoss, checkStructure, type GuardResult } from "./guard.ts";
import { USDC_MINT, execute, getOrder, toRawUsdc, type ExecuteResult, type Order } from "./jupiter.ts";
import { isStockMint } from "./mint-index.ts";
import { getBalance, getSignatureStatus, isValidAddress, loadFeePayer, rpc, simulateAccounts } from "./solana.ts";

export type OrderInput = { wallet: string; side: "buy" | "sell"; mint: string; amount: string };

/**
 * `signature` is the fee payer signature in base58, which is also the transaction id, so a client can look the swap up.
 */
export type SignedOrder = { requestId: string; transaction: string; outAmount: string; lastValidBlockHeight: number; signature: string };

export type SwapDeps = {
  isStockMint(m: string): Promise<boolean>;
  getOrder: typeof getOrder;
  execute: typeof execute;
  feePayer: Keypair;
  checkStructure: typeof checkStructure;
  checkLoss(tx: VersionedTransaction): Promise<GuardResult>;
  getBlockHeight(): Promise<number>;
  getSignatureStatus(signature: string): Promise<{ landed: boolean; err: unknown } | null>;
  now(): number;
  dailyCap: number;
  globalDailyCap: number;
};

type SwapResult = ExecuteResult & { requestId: string };

type Pending = { wallet: string; message: string; payerSignature: string; lastValidBlockHeight: number; expiresAt: number };

const PENDING_TTL_MS = 120000;
const RESULT_TTL_MS = 600000;
const BUY_AMOUNT = /^(0|[1-9][0-9]*)(\.[0-9]{1,6})?$/;
const SELL_AMOUNT = /^[1-9][0-9]*$/;
const U64_MAX = 18446744073709551615n;
const REQUEST_ID = /^[0-9A-Za-z-]{1,100}$/;
const MAX_TX_BYTES = 4096;
const MAX_TX_BASE64 = Math.ceil(MAX_TX_BYTES / 3) * 4;
const FAILED_MESSAGE = "The swap failed";
const LANDED_FAILED_CODE = -1;
const LOG_TEXT_LIMIT = 200;

/**
 * Jupiter execute codes that end an order for good, because Jupiter refused the transaction before it was sent or its
 * blockhash expired: -2 invalid signed transaction, -3 invalid message bytes, -1002 invalid transaction, -1003 transaction
 * not fully signed, -1005 transaction expired before it landed. Every other Failed code leaves the outcome unknown,
 * among them -1 (missing cached order), -1000 (failed to land), -1001 (unknown error) and any code not listed here.
 */
const FINAL_FAILURE_CODES: ReadonlySet<number> = new Set([-2, -3, -1002, -1003, -1005]);

/**
 * Process-memory swap state. Every map stays bounded: `prune` runs on each call and drops cap keys of earlier
 * UTC dates and pending orders and results past their time. A wallet cap key exists only while it counts at least
 * one order that the global cap also counts, so the cap keys of one day number at most the global cap plus one.
 * Pending orders and results exist only for orders that spent the caps, and in-flight entries only for pending orders.
 */
const caps = new Map<string, number>();
const pending = new Map<string, Pending>();
const results = new Map<string, { value: SwapResult; expiresAt: number }>();
const inFlight = new Map<string, Promise<SwapResult>>();

function invalid(message: string): AppError {
  return new AppError("INVALID_INPUT", message);
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function prune(now: number): void {
  const today = `:${utcDay(now)}`;
  for (const key of caps.keys()) if (!key.endsWith(today)) caps.delete(key);
  for (const [id, entry] of pending) if (entry.expiresAt <= now) pending.delete(id);
  for (const [id, entry] of results) if (entry.expiresAt <= now) results.delete(id);
}

/**
 * Checks and counts one sponsored order against the wallet cap and the global cap of the current UTC day.
 * It is synchronous and runs before any await, so parallel calls cannot pass a cap together.
 * Returns the two cap keys, for `refund`.
 */
function takeCaps(wallet: string, deps: SwapDeps): string[] {
  const now = deps.now();
  prune(now);
  const day = utcDay(now);
  const limits: [string, number][] = [
    [`${wallet}:${day}`, deps.dailyCap],
    [`all:${day}`, deps.globalDailyCap],
  ];
  if (limits.some(([key, limit]) => (caps.get(key) ?? 0) >= limit)) {
    throw new AppError("SPONSOR_LIMIT", "Daily sponsored swap limit reached");
  }
  for (const [key] of limits) caps.set(key, (caps.get(key) ?? 0) + 1);
  return limits.map(([key]) => key);
}

/**
 * Gives back the counts of an order that failed before the fee payer signed. A key that a new UTC day already
 * pruned stays gone, and a count that reaches 0 deletes its key.
 */
function refund(keys: string[]): void {
  for (const key of keys) {
    const count = caps.get(key) ?? 0;
    if (count > 1) caps.set(key, count - 1);
    else caps.delete(key);
  }
}

/**
 * Buy: a USD decimal string with at most 6 decimals, turned into raw USDC by `toRawUsdc` (1 to 10000 USD).
 * Sell: a whole raw token amount from 1 to the u64 maximum.
 */
function rawAmount(side: OrderInput["side"], amount: string): bigint {
  if (side === "buy") {
    if (!BUY_AMOUNT.test(amount)) throw invalid("amount must be a USD amount with at most 6 decimals");
    return toRawUsdc(Number(amount));
  }
  if (!SELL_AMOUNT.test(amount) || BigInt(amount) > U64_MAX) throw invalid("amount must be a whole token amount");
  return BigInt(amount);
}

/**
 * Writes one server log line with the prefix `swap:`. Control characters and line or paragraph separators become
 * spaces, so upstream text cannot start a forged log line, and the text is cut to 200 characters after the prefix,
 * so it never floods the log. Callers pass reasons and codes only, never a transaction, a key or an env value.
 */
function logSwap(text: string): void {
  console.error(`swap: ${text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ").slice(0, LOG_TEXT_LIMIT)}`);
}

/**
 * Logs the guard reason and returns a GUARD_REJECTED error with a fixed message, so the reason never reaches a response.
 */
function guardRejected(reason: string): AppError {
  logSwap(`guard rejected: ${reason}`);
  return new AppError("GUARD_REJECTED", "Swap transaction failed the fee payer check");
}

/**
 * Builds the order with Jupiter, checks it with both guards and signs it with the fee payer.
 * A request id that `executeOrder` would refuse throws UPSTREAM_ERROR before the signature, so the caps are given back.
 * The guards and the signature use the one transaction object read from Jupiter's answer, so the fee payer signs
 * exactly the bytes that passed the checks.
 */
async function signOrder(input: OrderInput, deps: SwapDeps): Promise<{ tx: VersionedTransaction; order: Order }> {
  if (!(await deps.isStockMint(input.mint))) throw new AppError("UNKNOWN_MINT", "Mint is not a tokenized stock");
  const amount = rawAmount(input.side, input.amount);
  const [inputMint, outputMint] = input.side === "buy" ? [USDC_MINT, input.mint] : [input.mint, USDC_MINT];
  const payer = deps.feePayer.publicKey;
  const order = await deps.getOrder({ inputMint, outputMint, amount, taker: input.wallet, payer: payer.toBase58() });
  if (!REQUEST_ID.test(order.requestId)) throw new AppError("UPSTREAM_ERROR", "Jupiter returned an invalid request id");
  let tx: VersionedTransaction;
  try {
    tx = VersionedTransaction.deserialize(Buffer.from(order.transaction, "base64"));
  } catch {
    throw new AppError("UPSTREAM_ERROR", "Jupiter returned an unreadable transaction");
  }
  const structure = deps.checkStructure(tx, { feePayer: payer, taker: new PublicKey(input.wallet) });
  if (!structure.ok) throw guardRejected(structure.reason);
  const loss = await deps.checkLoss(tx);
  if (!loss.ok) throw guardRejected(loss.reason);
  tx.sign([deps.feePayer]);
  return { tx, order };
}

/**
 * Creates a sponsored swap order: buy is USDC to `mint`, sell is `mint` to USDC; the wallet is the taker and the
 * fee payer pays the network fee and the rent of a new token account.
 * Validation order: wallet and side (INVALID_INPUT), then the caps (SPONSOR_LIMIT), then mint (UNKNOWN_MINT) and amount.
 * The caps count the order before the first await. They are given back when the order fails before the fee payer
 * signs. After the signature they stay spent, even when the swap later fails, because a failed swap still costs the fee wallet.
 * The global cap bounds the daily loss of many wallets, since a user can close the token account the fee payer
 * funded and keep its rent.
 * The signed order waits 2 minutes for `executeOrder`. A guard rejection has a fixed message; its reason goes to the
 * server log only, so no error carries the transaction, a key or an upstream body.
 */
export async function createOrder(input: OrderInput, deps: SwapDeps): Promise<SignedOrder> {
  if (!isValidAddress(input.wallet)) throw invalid("wallet must be a Solana address");
  if (input.side !== "buy" && input.side !== "sell") throw invalid("side must be buy or sell");
  const keys = takeCaps(input.wallet, deps);
  const { tx, order } = await signOrder(input, deps).catch((err: unknown) => {
    refund(keys);
    throw err;
  });
  const signature = bs58.encode(tx.signatures[0]);
  pending.set(order.requestId, {
    wallet: input.wallet,
    message: base64(tx.message.serialize()),
    payerSignature: signature,
    lastValidBlockHeight: order.lastValidBlockHeight,
    expiresAt: deps.now() + PENDING_TTL_MS,
  });
  return {
    requestId: order.requestId,
    transaction: base64(tx.serialize()),
    outAmount: String(order.outAmount),
    lastValidBlockHeight: order.lastValidBlockHeight,
    signature,
  };
}

/**
 * True when `signature` is a valid ed25519 signature of `message` by the wallet's public key.
 */
function signedBy(wallet: string, message: Uint8Array, signature: Uint8Array): boolean {
  const x = Buffer.from(bs58.decode(wallet)).toString("base64url");
  return verify(null, message, createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }), signature);
}

/**
 * True when `bytes` are exactly a canonical transaction with the stored message, the stored fee payer signature
 * and a second signature that the order's wallet made over that message. Bytes that do not parse are a mismatch,
 * never a throw.
 */
function matchesOrder(bytes: Buffer, order: Pending): boolean {
  try {
    const tx = VersionedTransaction.deserialize(bytes);
    const message = tx.message.serialize();
    return (
      Buffer.from(tx.serialize()).equals(bytes) &&
      base64(message) === order.message &&
      bs58.encode(tx.signatures[0]) === order.payerSignature &&
      signedBy(order.wallet, message, tx.signatures[1])
    );
  } catch {
    return false;
  }
}

/**
 * Stores the final result for 10 minutes and ends the pending order. `error` is a fixed server text for a failed
 * swap and null for a success, never an upstream string.
 */
function finish(requestId: string, status: ExecuteResult["status"], signature: string | null, code: number, deps: SwapDeps): SwapResult {
  const value = { status, signature, code, error: status === "Failed" ? FAILED_MESSAGE : null, requestId };
  results.set(requestId, { value, expiresAt: deps.now() + RESULT_TTL_MS });
  pending.delete(requestId);
  return value;
}

/**
 * Looks up the fee payer signature first. The lookup has three states: landed (confirmed or finalized), not found (null),
 * and unknown (`undefined` when the lookup fails, or a status that is only processed).
 * Landed gives its result without a Jupiter call, even after the block height passed.
 * Past `lastValidBlockHeight` (read at the RPC default commitment, finalized), not found ends the order with ORDER_EXPIRED,
 * because the transaction can never land, and unknown throws UPSTREAM_ERROR and keeps the order for a later retry.
 * With a valid block height, not found and unknown both go on to Jupiter, which is safe because the chain lands one
 * signature at most once.
 */
async function run(requestId: string, signedTransaction: string, order: Pending, deps: SwapDeps): Promise<SwapResult> {
  const status = await deps.getSignatureStatus(order.payerSignature).catch(() => undefined);
  if (status?.landed) {
    const ok = status.err === null;
    if (!ok) logSwap(`order ${requestId} landed with error ${JSON.stringify(status.err)}`);
    return finish(requestId, ok ? "Success" : "Failed", order.payerSignature, ok ? 0 : LANDED_FAILED_CODE, deps);
  }
  const height = await deps.getBlockHeight();
  if (!Number.isSafeInteger(height)) throw new AppError("UPSTREAM_ERROR", "Solana RPC returned an invalid block height");
  if (height > order.lastValidBlockHeight) {
    if (status !== null) throw new AppError("UPSTREAM_ERROR", "Swap outcome is not known yet");
    pending.delete(requestId);
    throw new AppError("ORDER_EXPIRED", "Order has expired");
  }
  const result = await deps.execute({ signedTransaction, requestId });
  if (result.status === "Failed") {
    logSwap(`order ${requestId} failed with code ${result.code}: ${result.error ?? "no message"}`);
    if (!FINAL_FAILURE_CODES.has(result.code)) throw new AppError("UPSTREAM_ERROR", "Swap outcome is not known yet");
  }
  return finish(requestId, result.status, result.signature ?? order.payerSignature, result.code, deps);
}

/**
 * Sends the user-signed order to Jupiter once.
 * A malformed `requestId` or a transaction over 4096 bytes throws INVALID_INPUT. A stored result returns at once,
 * with no Jupiter call, for 10 minutes. A call for an order already in flight returns the same promise, even after the
 * order's 2 minutes passed, like a stored result. A missing order throws ORDER_NOT_FOUND. A transaction that does not parse,
 * changes the stored message or fee payer signature, or lacks a valid ed25519 signature by the order's wallet throws TX_MISMATCH.
 * A landed fee payer signature returns its result
 * (code 0, or -1 when it landed with an error) without Jupiter. Else a block height past `lastValidBlockHeight` throws
 * ORDER_EXPIRED and ends the order when the signature is not found, or UPSTREAM_ERROR when its outcome is unknown. Jupiter receives the checked bytes, encoded again, never the text as received.
 * Jupiter's error text goes to the server log only; the result carries a fixed text. A Failed answer is final only
 * for a code in `FINAL_FAILURE_CODES`. Any other Failed answer, and a Jupiter call that throws, leave the outcome unknown:
 * the order stays, no result is stored and UPSTREAM_ERROR is thrown, so the next call goes through the signature lookup.
 * The result signature is Jupiter's, or the fee payer signature when Jupiter gives none.
 */
export async function executeOrder(
  input: { requestId: string; signedTransaction: string },
  deps: SwapDeps,
): Promise<SwapResult> {
  const { requestId, signedTransaction } = input;
  if (!REQUEST_ID.test(requestId)) throw invalid("requestId is not valid");
  if (signedTransaction.length > MAX_TX_BASE64) throw invalid("signedTransaction is too large");
  const bytes = Buffer.from(signedTransaction, "base64");
  if (bytes.length > MAX_TX_BYTES) throw invalid("signedTransaction is too large");
  prune(deps.now());
  const done = results.get(requestId);
  if (done) return done.value;
  const running = inFlight.get(requestId);
  if (running) return running;
  const order = pending.get(requestId);
  if (!order) throw new AppError("ORDER_NOT_FOUND", "Order not found");
  if (!matchesOrder(bytes, order)) throw new AppError("TX_MISMATCH", "Signed transaction does not match the order");
  const started = run(requestId, base64(bytes), order, deps).finally(() => inFlight.delete(requestId));
  inFlight.set(requestId, started);
  return started;
}

/**
 * Wires `SwapDeps` to the real modules, once per request, for both swap routes: the fee payer from
 * `FEE_PAYER_SECRET_KEY` (CONFIG_MISSING when absent), 10 orders per wallet per UTC day, `SPONSOR_GLOBAL_DAILY_CAP`
 * (default 200) for all wallets, and a loss limit of `FEE_PAYER_MAX_LOSS_LAMPORTS` (default 5000000) per order.
 */
export function realSwapDeps(): SwapDeps {
  const feePayer = loadFeePayer();
  const maxLossLamports = intEnv("FEE_PAYER_MAX_LOSS_LAMPORTS", 5000000);
  return {
    isStockMint,
    getOrder,
    execute,
    feePayer,
    checkStructure,
    checkLoss: (tx) =>
      checkPayerLoss(tx, { feePayer: feePayer.publicKey, maxLossLamports }, { getBalance, simulate: simulateAccounts }),
    getBlockHeight: () => rpc<number>("getBlockHeight", []),
    getSignatureStatus,
    now: Date.now,
    dailyCap: 10,
    globalDailyCap: intEnv("SPONSOR_GLOBAL_DAILY_CAP", 200),
  };
}

export function swapStateSize(): { caps: number; pending: number; results: number } {
  return { caps: caps.size, pending: pending.size, results: results.size };
}

export function resetSwapState(): void {
  caps.clear();
  pending.clear();
  results.clear();
  inFlight.clear();
}
