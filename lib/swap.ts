import { createPublicKey, verify } from "node:crypto";
import { PublicKey, VersionedTransaction, type Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { dayCounts, utcDay, type DayCounts } from "./counts.ts";
import { AppError } from "./http.ts";
import { intEnv, requireEnv } from "./env.ts";
import { checkPayerLoss, checkStructure, type GuardResult } from "./guard.ts";
import { USDC_MINT, execute, getOrder, parseUsd, type ExecuteResult, type Order } from "./jupiter.ts";
import { isStockMint } from "./mint-index.ts";
import { isRawAmount, isSolanaAddress } from "./parse.ts";
import {
  getBalance,
  getBlockHeight,
  getSignatureStatus,
  isBlockhashValid,
  loadFeePayer,
  simulateAccounts,
  type SignatureStatus,
  type SlotAnswer,
} from "./solana.ts";

export type OrderInput = { wallet: string; side: "buy" | "sell"; mint: string; amount: string };

/**
 * `signature` is the fee payer signature in base58, which is also the transaction id, so a client can look the swap up.
 */
export type SignedOrder = { requestId: string; transaction: string; outAmount: string; lastValidBlockHeight: number; signature: string };

/**
 * `startedAt` is the time this process started (`PROCESS_START` in production). The recovery path uses it in place of
 * the signing time, which it does not have, for the 90 s rule of the dead order check. `counts` holds the daily caps
 * (`dayCounts()` in production, so the caps survive a restart).
 */
export type SwapDeps = {
  isStockMint(m: string): Promise<boolean>;
  getOrder: typeof getOrder;
  execute: typeof execute;
  feePayer: Keypair;
  checkStructure: typeof checkStructure;
  checkLoss(tx: VersionedTransaction): Promise<GuardResult>;
  getBlockHeight(): Promise<number>;
  getSignatureStatus(signature: string): Promise<SlotAnswer<SignatureStatus | null>>;
  isBlockhashValid(blockhash: string): Promise<SlotAnswer<boolean>>;
  now(): number;
  dailyCap: number;
  globalDailyCap: number;
  maxOpenOrders: number;
  startedAt: number;
  counts: DayCounts;
};

/**
 * `signature` is always the fee payer signature of the order, which is also the transaction id.
 */
type SwapResult = { status: ExecuteResult["status"]; signature: string; code: number | null; error: string | null; requestId: string };

/**
 * `blockhash` is the `recentBlockhash` of the signed message, for the dead order check. `signedAt` is the `now()` time
 * right after the fee payer signed: the order waits in `pending` until 2 minutes after it, and the dead order check
 * trusts an expired blockhash only from `MIN_DEAD_AGE_MS` after it. `started` is true once an execute run started for
 * the order, before its first RPC call: from then on the order can land, so it blocks the other orders of its wallet
 * (`swapPending`). `sent` is true once a run called Jupiter's execute for the order, so a later run never sends it
 * again on a lookup that cannot rule out a landing. `jupiterFailed` is true once Jupiter answered Failed for the
 * order, so no later run sends it again at all. `capDay` and `capKeys` name the counts that `takeCaps` took: a refund
 * or a retake changes the counts of that UTC day, also after midnight.
 */
type Pending = {
  wallet: string;
  message: string;
  payerSignature: string;
  blockhash: string;
  lastValidBlockHeight: number;
  signedAt: number;
  capDay: string;
  capKeys: string[];
  counts: "held" | "kept" | "refunded";
  started: boolean;
  sent: boolean;
  jupiterFailed: boolean;
};

type Settling = { order: Pending; since: number };

const PENDING_TTL_MS = 120000;
const RESULT_TTL_MS = 600000;
const REQUEST_ID = /^[0-9A-Za-z-]{1,100}$/;
const MAX_TX_BYTES = 4096;
const MAX_TX_BASE64 = Math.ceil(MAX_TX_BYTES / 3) * 4;
const FAILED_MESSAGE = "The swap failed";
const LOG_TEXT_LIMIT = 200;
const SETTLING_MAX = 1000;
const SETTLE_BATCH = 20;
const SETTLE_GIVE_UP_MS = 600000;
const SETTLE_INTERVAL_MS = 5000;
const RECOVERED_MAX = 1000;

/**
 * The least time from the fee payer signature to a blockhash check whose `false` counts as expired. `isBlockhashValid`
 * also answers `false` for a blockhash that the RPC node's finalized bank does not hold yet: a blockhash newer than
 * that bank, or a node behind the node that gave Jupiter the blockhash. On the public mainnet RPC, a new blockhash read
 * `false` at finalized commitment in 7 of 8 trials, for about 0.4 s, and then `true`. Jupiter reads the blockhash
 * before the fee payer signs, so 90 s after the signature the blockhash is at least 90 s old, and a `false` means "too
 * new" only on a node whose finalized bank is more than 90 s old. The wait costs little: a blockhash lives 150 blocks,
 * at least about 60 s, and an order moves to the settle list 120 s after the signature. Known limit: the wait reads
 * the wall clock, so a clock step forward of 90 s or more can end it early.
 */
const MIN_DEAD_AGE_MS = 90000;

/**
 * The time this module loaded, once per process. Every order that an earlier process signed was signed before it, so
 * `MIN_DEAD_AGE_MS` after it such an order is at least that old.
 */
const PROCESS_START = Date.now();

/**
 * Process-memory swap state. Every map stays bounded: `prune` runs on each call, drops results past their time, and
 * moves pending orders past their time to `settling`, which holds 1000 orders at most. The cap counts live in
 * `SwapDeps.counts` (lib/counts.ts), under the keys `swap:<wallet>` and `swap:all` of a UTC day. The global count passes
 * the global cap only by `retake`, once per refunded order at most. A pending order holds its cap counts until it
 * leaves `pending`. `results` holds final results and the expired markers of dead orders for 10 minutes, and a
 * recovered answer (a landed result or the expired marker) enters it under the key `sig:<signature>`, only while it
 * holds fewer than 1000 entries. A requestId never holds `:`, so keys never clash.
 * In-flight entries exist only for running executes. `placing` counts, per wallet, the orders between the wallet check
 * and the signature, and a wallet key exists only while one runs. `settleRun` is the one settle pass that runs, or
 * null, and `lastPassAt` is the time the last pass started.
 */
const pending = new Map<string, Pending>();
const results = new Map<string, { value: SwapResult | "expired"; expiresAt: number }>();
const inFlight = new Map<string, Promise<SwapResult>>();
const settling = new Map<string, Settling>();
const placing = new Map<string, number>();
let settleRun: Promise<void> | null = null;
let lastPassAt = Number.NEGATIVE_INFINITY;

function invalid(message: string): AppError {
  return new AppError("INVALID_INPUT", message);
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function prune(now: number): void {
  for (const [id, entry] of pending) if (entry.signedAt + PENDING_TTL_MS <= now) startSettling(id, entry, now);
  for (const [id, entry] of results) if (entry.expiresAt <= now) results.delete(id);
}

/**
 * Moves an order past its 2 minutes from `pending` to `settling`. A full list first drops its oldest order without
 * a refund, so the list never holds more than 1000 orders and a lost order keeps its count.
 */
function startSettling(id: string, order: Pending, now: number): void {
  pending.delete(id);
  if (settling.size >= SETTLING_MAX) settling.delete(settling.keys().next().value as string);
  settling.set(id, { order, since: now });
}

/**
 * Checks and counts one sponsored order against the wallet cap and the global cap of the current UTC day, in one
 * all-or-nothing `take` of the day counts. The take is the guard against parallel calls: it counts both keys or
 * neither, in one PostgreSQL transaction or in one step of the memory store, so parallel calls cannot pass a cap
 * together. A used-up cap throws SPONSOR_LIMIT. Day counts that fail throw BUSY, so no order goes ahead without its
 * counts. Returns the day and the two cap keys, for `refund`.
 */
async function takeCaps(wallet: string, deps: SwapDeps): Promise<{ day: string; keys: string[] }> {
  const now = deps.now();
  prune(now);
  const day = utcDay(now);
  const limits: [string, number][] = [
    [`swap:${wallet}`, deps.dailyCap],
    ["swap:all", deps.globalDailyCap],
  ];
  if (!(await deps.counts.take(day, limits))) {
    throw new AppError("SPONSOR_LIMIT", "Daily sponsored swap limit reached");
  }
  return { day, keys: limits.map(([key]) => key) };
}

/**
 * Gives back the counts of an order that failed before the fee payer signed, or of a dead order, on the UTC day that
 * took them. The day counts never let a count go below 0, and a failed give back logs one line and never rejects.
 */
function refund(day: string, keys: string[], deps: SwapDeps): Promise<void> {
  return deps.counts.giveBack(day, keys);
}

/**
 * Gives back both counts of a dead order once: only an order that still holds its counts gives them back, and it is
 * then marked refunded, so a second call does nothing. The mark changes in the same step as the caller's state, and
 * the give back runs on without a wait.
 */
function refundOnce(order: Pending, deps: SwapDeps): void {
  if (order.counts !== "held") return;
  order.counts = "refunded";
  void refund(order.capDay, order.capKeys, deps);
}

/**
 * Takes the counts of a refunded order again, on the UTC day that took them, without the limit check, because its swap
 * landed after all and its slots are spent. It runs on without a wait, and a failure logs one line.
 */
function retake(order: Pending, deps: SwapDeps): void {
  void deps.counts.add(order.capDay, order.capKeys);
}

/**
 * Buy: a USD decimal string with at most 6 decimals, turned into raw USDC by `parseUsd` (1 to 10000 USD).
 * Sell: a whole raw token amount from 1 to the u64 maximum.
 */
function rawAmount(side: OrderInput["side"], amount: string): bigint {
  if (side === "buy") {
    return parseUsd(amount, "amount");
  }
  if (!isRawAmount(amount)) throw invalid("amount must be a whole token amount");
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
 * Logs the guard reason and returns a GUARD_REJECTED error with a fixed message, so the reason never reaches a
 * response.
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
async function signOrder(input: OrderInput, amount: bigint, deps: SwapDeps): Promise<{ tx: VersionedTransaction; order: Order }> {
  if (!(await deps.isStockMint(input.mint))) throw new AppError("UNKNOWN_MINT", "Mint is not a tokenized stock");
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
 * The signed orders that are not settled yet: every order in `pending` or the settle list. Each one holds its counts,
 * because `finish` and `expire` end an order when its counts change. A scan of both maps, at most the day's orders
 * plus 1000.
 */
function signedOrders(): Pending[] {
  return [...pending.values(), ...Array.from(settling.values(), (entry) => entry.order)];
}

/**
 * SWAP_PENDING when an order of `wallet` other than `except` has a started execute run and is not settled (not landed,
 * not dead, still in `pending` or the settle list), because its swap can still land and a second swap could buy twice.
 * Known limit: an order that the settle list drops (a full list, or the 10-minute give-up, also on a halted chain) no
 * longer blocks its wallet, though its counts stay.
 */
function swapPending(wallet: string, except?: Pending): void {
  if (signedOrders().some((order) => order !== except && order.wallet === wallet && order.started)) {
    throw new AppError("SWAP_PENDING", "Your last swap is not settled yet. Wait for it before you order again.");
  }
}

/**
 * Refuses a new order of a wallet that is not settled: `swapPending` first. Else the wallet's open orders, the orders
 * being placed and the signed orders, may number `maxOpenOrders` at most (SPONSOR_LIMIT).
 */
function checkWallet(wallet: string, deps: SwapDeps): void {
  swapPending(wallet);
  const orders = signedOrders().filter((order) => order.wallet === wallet);
  if ((placing.get(wallet) ?? 0) + orders.length >= deps.maxOpenOrders) {
    throw new AppError("SPONSOR_LIMIT", "This wallet has too many open orders");
  }
}

function placed(wallet: string): void {
  const count = placing.get(wallet) ?? 0;
  if (count > 1) placing.set(wallet, count - 1);
  else placing.delete(wallet);
}

/**
 * Signs one order and stores it as pending, with the cap day and the two cap keys it holds. The wallet check and the
 * `placing` count run before the first await, and the `placing` count ends in the same step that stores the order, so
 * parallel calls of one wallet cannot pass the open-order limit together. The caps are taken in the first await
 * (`takeCaps`). A call that the caps refuse, or whose signing fails, also ends its `placing` count, and a signing
 * failure gives the counts back before the call rejects.
 */
async function placeOrder(input: OrderInput, deps: SwapDeps): Promise<SignedOrder> {
  if (!isSolanaAddress(input.wallet)) throw invalid("wallet must be a Solana address");
  if (input.side !== "buy" && input.side !== "sell") throw invalid("side must be buy or sell");
  const amount = rawAmount(input.side, input.amount);
  checkWallet(input.wallet, deps);
  placing.set(input.wallet, (placing.get(input.wallet) ?? 0) + 1);
  let caps: { day: string; keys: string[] } | undefined;
  let signed: { tx: VersionedTransaction; order: Order };
  try {
    caps = await takeCaps(input.wallet, deps);
    signed = await signOrder(input, amount, deps);
  } catch (err) {
    if (caps) await refund(caps.day, caps.keys, deps);
    throw err;
  } finally {
    placed(input.wallet);
  }
  const { tx, order } = signed;
  const signature = bs58.encode(tx.signatures[0]);
  pending.set(order.requestId, {
    wallet: input.wallet,
    message: base64(tx.message.serialize()),
    payerSignature: signature,
    blockhash: tx.message.recentBlockhash,
    lastValidBlockHeight: order.lastValidBlockHeight,
    signedAt: deps.now(),
    capDay: caps.day,
    capKeys: caps.keys,
    counts: "held",
    started: false,
    sent: false,
    jupiterFailed: false,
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
 * Creates a sponsored swap order: buy is USDC to `mint`, sell is `mint` to USDC; the wallet is the taker and the
 * fee payer pays the network fee and the rent of a new token account.
 * Validation order: wallet and side (INVALID_INPUT), then amount (INVALID_INPUT or the errors of `parseUsd`), then an
 * order of the wallet with a started execute run that is not settled (SWAP_PENDING), then the open orders
 * (SPONSOR_LIMIT when the wallet already holds `maxOpenOrders`, 2 in production), then the caps (SPONSOR_LIMIT), then
 * mint (UNKNOWN_MINT). Thus a malformed amount takes no open slot and no cap count. The caps count the order in one
 * all-or-nothing take of the day counts before any upstream call, and they are given back when the order fails before
 * the fee payer signs. Day counts that fail answer BUSY, and the order then goes no further.
 * A signed order keeps both counts unless it is dead: the finalized block height passed `lastValidBlockHeight`, 90 s
 * (`MIN_DEAD_AGE_MS`) or more passed since the fee payer signed, the RPC then answers at finalized commitment that the
 * message's blockhash is not valid, and after that check the fee payer signature is not found in the full history by
 * a lookup whose `context.slot` is at or past the check's `context.slot`. A lookup from an earlier slot, or an answer
 * without a slot, is an unknown outcome, because it can come from a node that has not seen the block with the swap.
 * Before 90 s, a `false` blockhash check is an unknown outcome, because it can also mean that the blockhash is newer
 * than the node's finalized bank. Thus, while the RPC node's finalized bank is less than 90 s old, neither a wrong
 * `lastValidBlockHeight` from Jupiter nor a too new blockhash makes an order that can still land count as dead.
 * A dead order gives both counts back once, through `executeOrder` (ORDER_EXPIRED) or a settle pass; a landed order,
 * a final result, an outcome that a check still finds unknown 10 minutes or more after the order entered the settle
 * list, a height that stays valid for those 10 minutes, or a full settle list keep the counts. A failed blockhash check
 * is an unknown outcome.
 * A refunded order whose swap lands after all takes its counts again, without the limit check.
 * Known limits: a node could still answer `false` 90 s after the signature for a blockhash that its finalized bank
 * does not hold yet, and the slot rule then trusts its "not found". The swap routes need `SOLANA_RPC_URL`, one provider
 * RPC node, not the public load-balanced endpoint, whose calls can reach different nodes.
 * The global cap bounds the daily loss of many wallets, since a user can close the token account the fee payer
 * funded and keep its rent.
 * The signed order waits 2 minutes for `executeOrder` and then moves to the settle list. A guard rejection has a fixed
 * message; its reason goes to the server log only, so no error carries the transaction, a key or an upstream body.
 */
export function createOrder(input: OrderInput, deps: SwapDeps): Promise<SignedOrder> {
  return settleAfter(placeOrder(input, deps), deps);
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
 * Ends an order: it leaves `pending` or the settle list.
 */
function end(requestId: string): void {
  pending.delete(requestId);
  settling.delete(requestId);
}

function orderExpired(): AppError {
  return new AppError("ORDER_EXPIRED", "Order has expired");
}

/**
 * Ends a dead order: gives its counts back once and keeps an expired marker for 10 minutes, so a repeat execute
 * answers ORDER_EXPIRED with no RPC call.
 */
function expire(requestId: string, order: Pending, deps: SwapDeps): void {
  refundOnce(order, deps);
  results.set(requestId, { value: "expired", expiresAt: deps.now() + RESULT_TTL_MS });
  end(requestId);
}

function orderNotFound(): AppError {
  return new AppError("ORDER_NOT_FOUND", "Order not found");
}

/**
 * The result of a swap: `signature` is the fee payer signature, and `error` is a fixed server text for a failed swap
 * and null for a success, never an upstream string.
 */
function resultOf(requestId: string, signature: string, status: ExecuteResult["status"], code: number | null): SwapResult {
  return { status, signature, code, error: status === "Failed" ? FAILED_MESSAGE : null, requestId };
}

/**
 * The result of a fee payer signature that landed: Success with code 0, or Failed with code null when it landed with
 * an error, because the failure has no Jupiter code (Jupiter's -1 means a missing cached order). The error goes to the
 * server log only.
 */
function landedResult(requestId: string, signature: string, err: unknown): SwapResult {
  if (err === null) return resultOf(requestId, signature, "Success", 0);
  logSwap(`order ${requestId} landed with error ${JSON.stringify(err)}`);
  return resultOf(requestId, signature, "Failed", null);
}

/**
 * Stores the final result of a landed swap (a landing read from the chain, or a Jupiter Success) for 10 minutes and
 * ends the order. The order keeps its cap counts, and a refunded order takes them again, because its slots are spent.
 */
function finish(requestId: string, order: Pending, value: SwapResult, deps: SwapDeps): SwapResult {
  if (order.counts === "refunded") retake(order, deps);
  order.counts = "kept";
  results.set(requestId, { value, expiresAt: deps.now() + RESULT_TTL_MS });
  end(requestId);
  return value;
}

/**
 * Looks up a fee payer signature. A lookup that fails gives `undefined`, never a throw.
 */
function lookup(signature: string, deps: SwapDeps): Promise<SlotAnswer<SignatureStatus | null> | undefined> {
  return deps.getSignatureStatus(signature).catch(() => undefined);
}

/**
 * The `context.slot` of a blockhash check that found `blockhash` expired, or null for an unknown outcome. `since` is a
 * time at or after the fee payer signature: the signing time of an order, or the process start on the recovery path.
 * The check counts only when `since` is `MIN_DEAD_AGE_MS` (90 s) or more before `now()` and the RPC then says at
 * finalized commitment that the blockhash is not valid, so the transaction can never land in a later block. Before
 * that, or with no valid `since`, it gives null with no RPC call, because a `false` for a young blockhash can also mean
 * "not known yet". A valid blockhash, a check that fails and an answer without a slot also give null, never a throw.
 */
function expiredAt(blockhash: string, since: number, deps: SwapDeps): Promise<number | null> {
  if (!(deps.now() - since >= MIN_DEAD_AGE_MS)) return Promise.resolve(null);
  return deps.isBlockhashValid(blockhash).then(
    (check) => (check.value === false ? check.slot : null),
    () => null,
  );
}

/**
 * True when a lookup read after the expired blockhash check found no status, on a node view at or past that check's
 * slot. A lookup from an earlier or unknown slot may come from a node that has not seen the block with the swap yet,
 * so it does not prove that the swap never landed.
 */
function notFoundSince(found: SlotAnswer<SignatureStatus | null> | undefined, checkSlot: number): boolean {
  return found !== undefined && found.value === null && found.slot !== null && found.slot >= checkSlot;
}

/**
 * Ends an order whose fee payer signature landed, with its `landedResult`.
 */
function landed(requestId: string, order: Pending, err: unknown, deps: SwapDeps): SwapResult {
  return finish(requestId, order, landedResult(requestId, order.payerSignature, err), deps);
}

/**
 * The error of an execute whose swap may have landed or can still land. The client must call execute again with the
 * same requestId and never order again, because a second order could buy twice.
 */
function outcomeUnknown(): AppError {
  return new AppError("OUTCOME_UNKNOWN", "Swap outcome is not known yet. Call execute again with the same requestId.");
}

/**
 * The result a settle pass stored for an order while a run of it waited, or undefined when the order has none. During
 * a run, only a settle pass can end the order with a kept count, and it stores only a landing read from the chain.
 * Thus that result wins over the run's own answer. A kept order whose result is already gone throws OUTCOME_UNKNOWN.
 */
function settledMeanwhile(requestId: string, order: Pending): SwapResult | undefined {
  if (order.counts !== "kept") return undefined;
  const stored = results.get(requestId)?.value;
  if (stored === undefined || stored === "expired") throw outcomeUnknown();
  return stored;
}

/**
 * Looks up the fee payer signature first. The lookup has four states: landed (confirmed or finalized), processed,
 * not found (null) and failed (`undefined`).
 * Landed gives its result without a Jupiter call, even after the block height passed. Processed throws OUTCOME_UNKNOWN
 * and keeps the order, with no Jupiter call, because a processed transaction can still confirm and a second Jupiter
 * call could answer a failure for a swap that then lands.
 * Past `lastValidBlockHeight` (read at finalized commitment), not found next needs `expiredAt`: 90 s or more since the
 * signature, and the RPC says at finalized commitment that the message's blockhash is not valid. A younger order, a
 * valid blockhash, a failed check or a check without a slot throws OUTCOME_UNKNOWN and keeps the order, with no Jupiter
 * call, because Jupiter's `lastValidBlockHeight` is not trusted alone. Then the signature is looked up once more,
 * because the swap can land before the blockhash expires, and from then on no block can take it. Not found again, from
 * a node at or past the check's slot (`notFoundSince`), ends the order with ORDER_EXPIRED and gives its cap counts back
 * once, because the transaction can never land; landed gives its result; any other answer is an unknown outcome. A
 * landed result that a settle pass stored during the run wins over the expired marker and is returned.
 * A failed or processed lookup, before or after the height read, throws OUTCOME_UNKNOWN and keeps the order.
 * With a valid block height, not found goes on to Jupiter, which is safe because the chain lands one signature at most
 * once, but only while Jupiter never answered Failed for the order: after such an answer, a valid height throws
 * OUTCOME_UNKNOWN with no send, so only the lookup and the dead rule end the order. A resend follows only a send whose
 * answer never came (a timeout or a transport error). A failed lookup goes on to Jupiter only before the first send:
 * after a send, Jupiter could answer a failure for a swap that the first send landed, so it throws OUTCOME_UNKNOWN and
 * keeps the order. `sent` is set right before the Jupiter call. Every Jupiter Failed answer, whatever its code, is an
 * unknown outcome, because a broadcast by the user or an earlier send can land while Jupiter answers a failure: it
 * throws OUTCOME_UNKNOWN and keeps the order, and the next call or a settle pass decides by the lookup and the dead
 * rule. A landed result that a settle pass stored while Jupiter answered wins over Jupiter's answer.
 */
async function attempt(requestId: string, signedTransaction: string, order: Pending, deps: SwapDeps): Promise<SwapResult> {
  const status = (await lookup(order.payerSignature, deps))?.value;
  if (status?.landed) return landed(requestId, order, status.err, deps);
  if (status?.landed === false || (status === undefined && order.sent)) throw outcomeUnknown();
  const height = await deps.getBlockHeight();
  if (!Number.isSafeInteger(height)) throw new AppError("UPSTREAM_ERROR", "Solana RPC returned an invalid block height");
  if (height > order.lastValidBlockHeight) {
    const checkSlot = status === null ? await expiredAt(order.blockhash, order.signedAt, deps) : null;
    if (checkSlot === null) throw outcomeUnknown();
    const again = await lookup(order.payerSignature, deps);
    if (again?.value?.landed) return landed(requestId, order, again.value.err, deps);
    if (!notFoundSince(again, checkSlot)) throw outcomeUnknown();
    const stored = settledMeanwhile(requestId, order);
    if (stored) return stored;
    expire(requestId, order, deps);
    throw orderExpired();
  }
  if (order.jupiterFailed) throw outcomeUnknown();
  order.sent = true;
  const result = await deps.execute({ signedTransaction, requestId });
  if (result.signature !== null && result.signature !== order.payerSignature) {
    logSwap(`order ${requestId} got another signature from Jupiter`);
  }
  if (result.status === "Failed") {
    order.jupiterFailed = true;
    logSwap(`order ${requestId} failed with code ${result.code}: ${result.error ?? "no message"}`);
  }
  const settled = settledMeanwhile(requestId, order);
  if (settled) return settled;
  if (result.status === "Failed") throw outcomeUnknown();
  return finish(requestId, order, resultOf(requestId, order.payerSignature, result.status, result.code), deps);
}

/**
 * Runs `attempt` for one order. Once the order was sent to Jupiter, every error but ORDER_EXPIRED becomes
 * OUTCOME_UNKNOWN, also a Jupiter call that throws and a failed block height read, because the sent transaction can
 * still land. Before the first send, a plain RPC failure keeps its UPSTREAM_ERROR.
 */
function run(requestId: string, signedTransaction: string, order: Pending, deps: SwapDeps): Promise<SwapResult> {
  return attempt(requestId, signedTransaction, order, deps).catch((err: unknown) => {
    throw order.sent && !(err instanceof AppError && err.code === "ORDER_EXPIRED") ? outcomeUnknown() : err;
  });
}

/**
 * The base58 fee payer signature and the blockhash of a transaction whose account key 0 is the fee payer and whose
 * signature 0 is a valid ed25519 signature of the fee payer over the message bytes, else null. Bytes that do not parse
 * give null.
 */
function feePayerSigned(bytes: Buffer, feePayer: Keypair): { signature: string; blockhash: string } | null {
  try {
    const tx = VersionedTransaction.deserialize(bytes);
    const payer = feePayer.publicKey;
    if (!tx.message.staticAccountKeys[0]?.equals(payer)) return null;
    if (!signedBy(payer.toBase58(), tx.message.serialize(), tx.signatures[0])) return null;
    return { signature: bs58.encode(tx.signatures[0]), blockhash: tx.message.recentBlockhash };
  } catch {
    return null;
  }
}

function txMismatch(): AppError {
  return new AppError("TX_MISMATCH", "Signed transaction does not match the order");
}

/**
 * The stored permanent answer for a fee payer signature: a recovered answer under `sig:<signature>` (a landed result
 * or the expired marker), or else a final result of an order of this process with that signature, whatever requestId
 * it was stored under. Thus a swap that this process finished, maybe younger than 90 s, never reaches the dead rule.
 */
function storedAnswer(signature: string): SwapResult | "expired" | undefined {
  const recovered = results.get(`sig:${signature}`)?.value;
  if (recovered !== undefined) return recovered;
  for (const { value } of results.values()) if (value !== "expired" && value.signature === signature) return value;
  return undefined;
}

/**
 * Stores a permanent answer of the recovery path under its signature alone, for 10 minutes, while `results` holds
 * fewer than 1000 entries.
 */
function remember(signature: string, value: SwapResult | "expired", deps: SwapDeps): void {
  if (results.size < RECOVERED_MAX) results.set(`sig:${signature}`, { value, expiresAt: deps.now() + RESULT_TTL_MS });
}

function recoveredLanding(requestId: string, signature: string, err: unknown, deps: SwapDeps): SwapResult {
  const value = landedResult(requestId, signature, err);
  remember(signature, value, deps);
  return value;
}

/**
 * Answers an execute call with no order, no run and no stored result for its requestId, as after a restart or after
 * the result's 10 minutes, so the swap of a transaction that the fee payer signed still gets a safe answer. It never
 * calls Jupiter and never changes a cap count.
 * - A transaction without a valid fee payer signature on account key 0 throws ORDER_NOT_FOUND with no RPC call.
 * - A stored permanent answer for the signature (`storedAnswer`) returns with no RPC call: a landed result with the
 *   caller's requestId, or ORDER_EXPIRED. The key is the signature alone, so a new requestId never skips the store.
 *   It comes before the next check, because twin orders (one message, so one fee payer signature) are one
 *   transaction: when one twin landed, the other twin is still held but the swap has its answer.
 * - The transaction of an order still in `pending` or the settle list, sent under another requestId, throws
 *   TX_MISMATCH with no RPC call.
 * - Else it follows the order of `attempt`, read-only: landed gives its `landedResult`; processed or a failed lookup
 *   throws OUTCOME_UNKNOWN; not found goes to the blockhash check at finalized commitment (`expiredAt`, with the
 *   process start in place of the signing time) and a second lookup. Landed then gives its result; not found from a
 *   node at or past the check's slot (`notFoundSince`) is dead and throws ORDER_EXPIRED; every other case throws
 *   OUTCOME_UNKNOWN.
 * Landed results and the dead answer are stored with `remember`.
 */
async function recover(requestId: string, bytes: Buffer, deps: SwapDeps): Promise<SwapResult> {
  const signed = feePayerSigned(bytes, deps.feePayer);
  if (signed === null) throw orderNotFound();
  const { signature, blockhash } = signed;
  const stored = storedAnswer(signature);
  if (stored === "expired") throw orderExpired();
  if (stored) return { ...stored, requestId };
  if (signedOrders().some((order) => order.payerSignature === signature)) throw txMismatch();
  const found = await lookup(signature, deps);
  if (found?.value?.landed) return recoveredLanding(requestId, signature, found.value.err, deps);
  if (found?.value !== null) throw outcomeUnknown();
  const checkSlot = await expiredAt(blockhash, deps.startedAt, deps);
  if (checkSlot === null) throw outcomeUnknown();
  const again = await lookup(signature, deps);
  if (again?.value?.landed) return recoveredLanding(requestId, signature, again.value.err, deps);
  if (!notFoundSince(again, checkSlot)) throw outcomeUnknown();
  remember(signature, "expired", deps);
  throw orderExpired();
}

/**
 * Checks one execute call: the input checks, then a stored result for the requestId, a run in flight, an expired
 * marker, and then the order in `pending` or the settle list, whose run it starts once its bytes match the order and
 * no other order of its wallet has a started run that is not settled (`swapPending`). The check and the `started` mark
 * run before the first await, so two parallel executes of one wallet cannot both start. With no order, `recover`
 * answers from the chain, read-only.
 */
async function submitOrder(input: { requestId: string; signedTransaction: string }, deps: SwapDeps): Promise<SwapResult> {
  const { requestId, signedTransaction } = input;
  if (!REQUEST_ID.test(requestId)) throw invalid("requestId is not valid");
  if (signedTransaction.length > MAX_TX_BASE64) throw invalid("signedTransaction is too large");
  const bytes = Buffer.from(signedTransaction, "base64");
  if (bytes.length > MAX_TX_BYTES) throw invalid("signedTransaction is too large");
  prune(deps.now());
  const done = results.get(requestId);
  if (done && done.value !== "expired") return done.value;
  const running = inFlight.get(requestId);
  if (running) return running;
  if (done) throw orderExpired();
  const order = pending.get(requestId) ?? settling.get(requestId)?.order;
  if (!order) return recover(requestId, bytes, deps);
  if (!matchesOrder(bytes, order)) throw txMismatch();
  swapPending(order.wallet, order);
  order.started = true;
  const started = run(requestId, base64(bytes), order, deps).finally(() => inFlight.delete(requestId));
  inFlight.set(requestId, started);
  return started;
}

/**
 * Sends the user-signed order to Jupiter once.
 * A malformed `requestId` or a transaction over 4096 bytes throws INVALID_INPUT. A stored result returns at once,
 * with no Jupiter call, for 10 minutes, and an order found dead throws ORDER_EXPIRED for 10 minutes the same way.
 * A call for an order already in flight joins that run, even after the order's 2 minutes passed or a settle pass
 * found it dead, because the run can still land. An order in the settle list, past its 2 minutes, takes the same
 * checks and the same status path as a pending order. A missing order takes the recovery path below. A transaction
 * that does not parse, changes the stored message or fee payer signature, or lacks a valid ed25519 signature by the
 * order's wallet throws TX_MISMATCH.
 * With no order, no run and no stored result, as after a restart or after the result's 10 minutes, `recover` answers
 * read-only: a landed swap returns its result; a swap that has not landed throws OUTCOME_UNKNOWN until the dead rule
 * holds (with the process start in place of the signing time) and then ORDER_EXPIRED; the transaction of an order
 * still held under another requestId throws TX_MISMATCH; a transaction without a valid fee payer signature throws
 * ORDER_NOT_FOUND. This path never calls Jupiter and never changes a cap count.
 * A landed fee payer signature returns its result (code 0, or null when it landed with an error) without Jupiter. A
 * processed one throws OUTCOME_UNKNOWN and keeps the order, also without Jupiter. So does a failed lookup after the
 * order was sent to Jupiter once. Else a block height past `lastValidBlockHeight` throws ORDER_EXPIRED, ends the order
 * and gives its cap counts back once when, 90 s or more after the signature, the blockhash reads as not valid at
 * finalized commitment and the signature is then not found. It throws OUTCOME_UNKNOWN, with no Jupiter call, when the
 * outcome is unknown, also for a `false` blockhash check before 90 s. Jupiter receives the checked bytes, encoded
 * again, never the text as received.
 * Jupiter's error text goes to the server log only. Every Failed answer, and a Jupiter call that throws, leave the
 * outcome unknown: the order stays, no result is stored and OUTCOME_UNKNOWN is thrown, so the next call goes through
 * the signature lookup. Once the order was sent, every error but ORDER_EXPIRED is OUTCOME_UNKNOWN. After a Failed
 * answer the order is never sent again; only a send whose answer never came can be sent again.
 * The result signature is always the order's fee payer signature. A different signature from Jupiter goes to the
 * server log as one fixed line, and the order's value stays.
 */
export function executeOrder(input: { requestId: string; signedTransaction: string }, deps: SwapDeps): Promise<SwapResult> {
  return settleAfter(submitOrder(input, deps), deps);
}

/**
 * Waits for one swap call, then starts a settle pass whatever its outcome. The call never waits for the pass.
 */
async function settleAfter<T>(call: Promise<T>, deps: SwapDeps): Promise<T> {
  try {
    return await call;
  } finally {
    void settleOrders(deps);
  }
}

/**
 * Settles one order of the settle list whose block height passed. The blockhash check (`expiredAt`) comes first, and
 * only an expired blockhash leads to the lookup, so the lookup sees every block that can hold the transaction. Landed
 * stores its result and keeps the counts, also when execute ended the order meanwhile (a refunded order takes its
 * counts again, a kept one stays kept and its result follows the chain). Not found from a node at or past the check's
 * slot gives the counts back once. An unknown outcome (an order signed less than 90 s ago, which a pass sees only after
 * the clock stepped back, a valid blockhash, a failed blockhash check, an answer without a slot, a lookup from an
 * earlier slot, a failed lookup or a processed status) waits for a later pass, and when the order entered the list 10
 * minutes or more before `now` (the time the pass started), it leaves the list after this check with its counts kept.
 * Thus the give-up drops a ready order only after a check found it still unknown. Apart from a landing, an order that
 * left the list meanwhile (ended or dropped) stays as it is.
 */
async function settleOne(id: string, entry: Settling, now: number, deps: SwapDeps): Promise<void> {
  const checkSlot = await expiredAt(entry.order.blockhash, entry.order.signedAt, deps);
  const found = checkSlot === null ? undefined : await lookup(entry.order.payerSignature, deps);
  if (found?.value?.landed) landed(id, entry.order, found.value.err, deps);
  else if (settling.get(id) !== entry) return;
  else if (checkSlot !== null && notFoundSince(found, checkSlot)) expire(id, entry.order, deps);
  else if (now - entry.since >= SETTLE_GIVE_UP_MS) settling.delete(id);
}

/**
 * One settle pass. First one block height read: when it fails, the whole pass ends with nothing dropped. An order whose
 * `lastValidBlockHeight` is at or above that height is not ready: it waits without an RPC call, and when it entered the
 * list 10 minutes or more before `now` (the time the pass started), it leaves with its counts kept, so a far-future
 * height never keeps an order for ever. The 20 oldest ready orders (`lastValidBlockHeight` below the height) then get
 * one blockhash check and one status lookup each at most (`settleOne`). Orders that are not ready never take a batch
 * slot, so they cannot stall the orders behind them.
 */
async function settlePass(deps: SwapDeps, now: number): Promise<void> {
  const height = await deps.getBlockHeight();
  if (!Number.isSafeInteger(height)) throw new AppError("UPSTREAM_ERROR", "Solana RPC returned an invalid block height");
  const ready: [string, Settling][] = [];
  for (const [id, entry] of settling) {
    if (entry.order.lastValidBlockHeight < height) ready.push([id, entry]);
    else if (now - entry.since >= SETTLE_GIVE_UP_MS) settling.delete(id);
  }
  for (const [id, entry] of ready.slice(0, SETTLE_BATCH)) await settleOne(id, entry, now, deps);
}

/**
 * Starts a settle pass over the orders past their 2 minutes, or returns the pass that already runs, so only one pass
 * runs at a time. A new pass starts only 5 seconds or more after the last one started, so a flood of calls costs
 * one block height read per 5 seconds at most. A clock that stepped back to before the last start lets the next pass
 * start, so the throttle never stalls the list. Both swap calls start it when they end. It never rejects: a failed
 * pass goes to the server log with its error code, and its orders wait for the next pass.
 */
export function settleOrders(deps: SwapDeps): Promise<void> {
  const now = deps.now();
  prune(now);
  if (settleRun) return settleRun;
  if (settling.size === 0 || (now >= lastPassAt && now - lastPassAt < SETTLE_INTERVAL_MS)) return Promise.resolve();
  lastPassAt = now;
  const started: Promise<void> = settlePass(deps, now)
    .catch((err: unknown) => logSwap(`settle pass failed: ${err instanceof AppError ? err.code : "unexpected error"}`))
    .finally(() => {
      if (settleRun === started) settleRun = null;
    });
  settleRun = started;
  return started;
}

/**
 * Wires `SwapDeps` to the real modules, once per request, for both swap routes: the fee payer from
 * `FEE_PAYER_SECRET_KEY` and the RPC node from `SOLANA_RPC_URL` (CONFIG_MISSING when either is absent, so the swap
 * path never falls back to the public load-balanced endpoint, whose nodes can disagree), the daily caps in `dayCounts()`
 * (CONFIG_MISSING without `DATABASE_URL` in production), 10 orders per wallet per UTC day, `SPONSOR_GLOBAL_DAILY_CAP`
 * (default 200) for all wallets, a loss limit of `FEE_PAYER_MAX_LOSS_LAMPORTS` (default 5000000) per order, and the
 * block height and the blockhash check at finalized commitment, the commitment the expiry rule needs.
 */
export function realSwapDeps(): SwapDeps {
  const feePayer = loadFeePayer();
  requireEnv("SOLANA_RPC_URL");
  const counts = dayCounts();
  const maxLossLamports = intEnv("FEE_PAYER_MAX_LOSS_LAMPORTS", 5000000);
  return {
    isStockMint,
    getOrder,
    execute,
    feePayer,
    checkStructure,
    checkLoss: (tx) =>
      checkPayerLoss(tx, { feePayer: feePayer.publicKey, maxLossLamports }, { getBalance, simulate: simulateAccounts }),
    getBlockHeight,
    getSignatureStatus,
    isBlockhashValid,
    now: Date.now,
    dailyCap: 10,
    globalDailyCap: intEnv("SPONSOR_GLOBAL_DAILY_CAP", 200),
    maxOpenOrders: 2,
    startedAt: PROCESS_START,
    counts,
  };
}

export function swapStateSize(): { pending: number; results: number; settling: number } {
  return { pending: pending.size, results: results.size, settling: settling.size };
}

export function resetSwapState(): void {
  pending.clear();
  results.clear();
  inFlight.clear();
  settling.clear();
  placing.clear();
  settleRun = null;
  lastPassAt = Number.NEGATIVE_INFINITY;
}
