import { createPublicKey, verify } from "node:crypto";
import { PublicKey, VersionedTransaction, type Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { database, type Db } from "./db.ts";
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
import {
  afterJupiter,
  claimOrder,
  claimReady,
  dropPlacing,
  dropUnready,
  expireOrder,
  finishOrder,
  giveUp,
  markSent,
  openPlacing,
  readOrder,
  releaseClaim,
  releaseSettle,
  remember,
  startSettle,
  storeOrder,
  storedAnswer,
  swapStateSize as storedSizes,
  sweepPlacings,
  tidySettle,
  SETTLE_BUDGET_MS,
  SETTLE_GIVE_UP_MS,
  type Answer,
  type SwapOrder,
  type SwapResult,
} from "./swap-orders.ts";

export type OrderInput = { wallet: string; side: "buy" | "sell"; mint: string; amount: string };

/**
 * `signature` is the fee payer signature in base58, which is also the transaction id, so a client can look the swap up.
 */
export type SignedOrder = { requestId: string; transaction: string; outAmount: string; lastValidBlockHeight: number; signature: string };

/**
 * `startedAt` is the time this process started (`PROCESS_START` in production). The recovery path uses it in place of
 * the signing time, which it does not have, for the 90 s rule of the dead order check. `db` holds the swap state and
 * the daily caps (packages/core/swap-orders.ts and packages/core/counts.ts), so every replica shares them and a restart keeps them.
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
  db: Db;
};

const REQUEST_ID = /^[0-9A-Za-z-]{1,100}$/;
const MAX_TX_BYTES = 4096;
const MAX_TX_BASE64 = Math.ceil(MAX_TX_BYTES / 3) * 4;
const FAILED_MESSAGE = "The swap failed";
const LOG_TEXT_LIMIT = 200;

/**
 * The least time from the fee payer signature to a blockhash check whose `false` counts as expired. `isBlockhashValid`
 * also answers `false` for a blockhash that the RPC node's finalized bank does not hold yet: a blockhash newer than
 * that bank, or a node behind the node that gave Jupiter the blockhash. On the public mainnet RPC, a new blockhash read
 * `false` at finalized commitment in 7 of 8 trials, for about 0.4 s, and then `true`. Jupiter reads the blockhash
 * before the fee payer signs, so 90 s after the signature the blockhash is at least 90 s old, and a `false` means "too
 * new" only on a node whose finalized bank is more than 90 s old. The wait costs little: a blockhash lives 150 blocks,
 * at least about 60 s, and an order moves to the settle list 120 s after the signature. Known limit: the wait reads
 * the wall clock of the replica that checks, so a clock step forward of 90 s or more, or a replica clock 90 s or more
 * ahead of the replica that signed, can end it early.
 */
const MIN_DEAD_AGE_MS = 90000;

/**
 * The time this module loaded, once per process. The recovery path uses it in place of a signing time. Every order
 * that an earlier process signed was signed before it, so `MIN_DEAD_AGE_MS` after it such an order is at least that
 * old. An order that another replica signed after it reaches the recovery path only once its row is no longer open
 * (decided, or off the settle list at least 2 minutes after its signature), so it is older than 90 s too.
 */
const PROCESS_START = Date.now();

/**
 * The database of the swap routes without `DATABASE_URL` outside production: every step answers CONFIG_MISSING, so no
 * swap state falls back to process memory.
 */
const NO_DATABASE: Db = {
  query: () => Promise.reject(new AppError("CONFIG_MISSING", "Missing environment variable DATABASE_URL")),
  transaction: () => Promise.reject(new AppError("CONFIG_MISSING", "Missing environment variable DATABASE_URL")),
};

/**
 * The swap state of this process only. Every order, result and cap count lives in PostgreSQL (packages/core/swap-orders.ts), so
 * these never decide a rule across replicas. `inFlight` holds the running execute runs with their claimed orders, so a
 * second call of this process joins a run. `entering` holds, per request id, the call that reads and claims its order,
 * so the next call for that id waits for it and then finds the run. `settleRun` is the settle pass of this process that
 * runs, or null, and `settleHold` is the hold of that pass on the orders that it took.
 */
const inFlight = new Map<string, { answer: Promise<SwapResult>; order: SwapOrder; db: Db }>();
const entering = new Map<string, Promise<void>>();
let settleRun: Promise<void> | null = null;
let settleHold: { db: Db; claim: string; requestIds: string[] } | null = null;

function invalid(message: string): AppError {
  return new AppError("INVALID_INPUT", message);
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function busy(): AppError {
  return new AppError("BUSY", "Service is busy, try again later");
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

function swapPending(): AppError {
  return new AppError("SWAP_PENDING", "Your last swap is not settled yet. Wait for it before you order again.");
}

/**
 * Signs one order and stores it as pending. `openPlacing` first checks the wallet and takes the caps in one
 * transaction under the advisory lock of the wallet, and inserts a placing row that holds the cap counts and counts as
 * an open order, so parallel calls of one wallet on any replica cannot pass the open-order limit together. A signing
 * failure deletes the placing row and gives the counts back in one transaction before the call rejects. A signed order
 * then takes the place of its placing row. When that fails, the signed transaction never leaves the server, so it can
 * never land: a database failure answers BUSY and leaves the placing row, whose counts the next order of the wallet or
 * a settle pass gives back after `PLACING_TTL_MS`; a request id of Jupiter that is already in the table gives the
 * counts back and answers UPSTREAM_ERROR.
 */
async function placeOrder(input: OrderInput, deps: SwapDeps): Promise<SignedOrder> {
  if (!isSolanaAddress(input.wallet)) throw invalid("wallet must be a Solana address");
  if (input.side !== "buy" && input.side !== "sell") throw invalid("side must be buy or sell");
  const amount = rawAmount(input.side, input.amount);
  const placing = await openPlacing(deps.db, input.wallet, deps.now(), deps);
  if (placing === "swap-pending") throw swapPending();
  if (placing === "open-limit") throw new AppError("SPONSOR_LIMIT", "This wallet has too many open orders");
  if (placing === "cap-limit") throw new AppError("SPONSOR_LIMIT", "Daily sponsored swap limit reached");
  let signed: { tx: VersionedTransaction; order: Order };
  try {
    signed = await signOrder(input, amount, deps);
  } catch (err) {
    await dropPlacing(deps.db, placing.id);
    throw err;
  }
  const { tx, order } = signed;
  const signature = bs58.encode(tx.signatures[0]);
  const stored = await storeOrder(deps.db, placing.id, {
    requestId: order.requestId,
    message: base64(tx.message.serialize()),
    payerSignature: signature,
    blockhash: tx.message.recentBlockhash,
    lastValidBlockHeight: order.lastValidBlockHeight,
    signedAt: deps.now(),
  });
  if (stored === "taken") {
    await dropPlacing(deps.db, placing.id);
    throw new AppError("UPSTREAM_ERROR", "Jupiter returned a request id that is in use");
  }
  if (stored === "gone") {
    logSwap(`order ${order.requestId} lost its placing row before it was stored`);
    throw busy();
  }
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
 * the fee payer signs. A database that fails answers BUSY, and the order then goes no further.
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
 * RPC node, not the public load-balanced endpoint, whose calls can reach different nodes. The times of the swap state
 * (the 2 minutes, the claims, the 10-minute results) come from the clock of the replica that writes them, so a clock
 * skew between replicas moves those times by the skew.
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
function matchesOrder(bytes: Buffer, order: SwapOrder): boolean {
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

function orderExpired(): AppError {
  return new AppError("ORDER_EXPIRED", "Order has expired");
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
 * Ends an order whose fee payer signature landed, with its `landedResult`: `finishOrder` stores the result for 10
 * minutes and closes the order, and a refunded order takes its counts again in the same transaction, because its
 * slots are spent.
 */
function landed(requestId: string, order: SwapOrder, err: unknown, deps: SwapDeps): Promise<SwapResult> {
  return finishOrder(deps.db, requestId, landedResult(requestId, order.payerSignature, err), deps.now());
}

/**
 * The error of an execute whose swap may have landed or can still land. The client must call execute again with the
 * same requestId and never order again, because a second order could buy twice.
 */
function outcomeUnknown(): AppError {
  return new AppError("OUTCOME_UNKNOWN", "Swap outcome is not known yet. Call execute again with the same requestId.");
}

/**
 * Looks up the fee payer signature first. The lookup has four states: landed (confirmed or finalized), processed, not
 * found (null) and failed (`undefined`).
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
 * landed result that a settle pass stored during the run wins over the expired marker and is returned. A failed or
 * processed lookup, before or after the height read, throws OUTCOME_UNKNOWN and keeps the order. With a valid block
 * height, not found goes on to Jupiter, which is safe because the chain lands one signature at most once, but only
 * while Jupiter never answered Failed for the order: after such an answer, a valid height throws OUTCOME_UNKNOWN with
 * no send, so only the lookup and the dead rule end the order. A resend follows only a send whose answer never came (a
 * timeout or a transport error). A failed lookup goes on to Jupiter only before the first send: after a send, Jupiter
 * could answer a failure for a swap that the first send landed, so it throws OUTCOME_UNKNOWN and keeps the order.
 * `sent` is stored in the order row before the Jupiter call, and a failure to store it answers BUSY with no send. A run
 * that lost its claim, or whose order a settle pass closed meanwhile, throws OUTCOME_UNKNOWN there with no send
 * (`markSent`). Every Jupiter Failed answer, whatever its code, is an unknown outcome, because a broadcast by the user
 * or an earlier send can land while Jupiter answers a failure: it marks the order in its row, throws OUTCOME_UNKNOWN
 * and keeps the order, and the next call or a settle pass decides by the lookup and the dead rule. A landed result that
 * a settle pass stored while Jupiter answered wins over Jupiter's answer (`afterJupiter`), and so does one stored
 * before the run found the order dead (`expireOrder`). Each decision changes the order row and its cap counts in one
 * transaction.
 */
async function attempt(requestId: string, signedTransaction: string, order: SwapOrder, deps: SwapDeps): Promise<SwapResult> {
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
    const ended = await expireOrder(deps.db, requestId, deps.now(), "run");
    if (ended === "unknown") throw outcomeUnknown();
    if (ended === "expired" || ended === "left") throw orderExpired();
    return ended;
  }
  if (order.jupiterFailed) throw outcomeUnknown();
  if (!(await markSent(deps.db, order, deps.now()))) throw outcomeUnknown();
  order.sent = true;
  const result = await deps.execute({ signedTransaction, requestId });
  if (result.signature !== null && result.signature !== order.payerSignature) {
    logSwap(`order ${requestId} got another signature from Jupiter`);
  }
  if (result.status === "Failed") {
    logSwap(`order ${requestId} failed with code ${result.code}: ${result.error ?? "no message"}`);
  }
  const value = result.status === "Failed" ? null : resultOf(requestId, order.payerSignature, result.status, result.code);
  const settled = await afterJupiter(deps.db, order, value, deps.now());
  if (settled === "unknown") throw outcomeUnknown();
  return settled;
}

/**
 * Runs `attempt` for one order. Once the order was sent to Jupiter, every error but ORDER_EXPIRED becomes
 * OUTCOME_UNKNOWN, also a Jupiter call that throws, a failed block height read and a failed database step, because the
 * sent transaction can still land. Before the first send, a plain RPC failure keeps its UPSTREAM_ERROR.
 */
function run(requestId: string, signedTransaction: string, order: SwapOrder, deps: SwapDeps): Promise<SwapResult> {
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
 * Returns the landed result of the recovery path and stores it under its signature alone (`remember`).
 */
async function recoveredLanding(requestId: string, signature: string, err: unknown, deps: SwapDeps): Promise<SwapResult> {
  const value = landedResult(requestId, signature, err);
  await remember(deps.db, signature, value, deps.now());
  return value;
}

/**
 * Answers an execute call with no open order, no run and no stored result for its requestId, as after the result's
 * 10 minutes, so the swap of a transaction that the fee payer signed still gets a safe answer. It never calls Jupiter
 * and never changes a cap count.
 * - A transaction without a valid fee payer signature on account key 0 throws ORDER_NOT_FOUND with no RPC call.
 * - A stored permanent answer for the signature (`storedAnswer`: a recovered answer, or else a live final result of
 *   any order with that signature, whatever requestId it was stored under) returns with no RPC call: a landed result
 *   with the caller's requestId, or ORDER_EXPIRED. The key is the signature alone, so a new requestId never skips the
 *   store, and a swap that a replica finished, maybe younger than 90 s, never reaches the dead rule. It comes before
 *   the next check, because twin orders (one message, so one fee payer signature) are one transaction: when one twin
 *   landed, the other twin is still held but the swap has its answer.
 * - The transaction of an order still pending or on the settle list, sent under another requestId, throws TX_MISMATCH
 *   with no RPC call.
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
  const stored = await storedAnswer(deps.db, signature, deps.now());
  if (stored.answer === "expired") throw orderExpired();
  if (stored.answer) return { ...stored.answer, requestId };
  if (stored.held) throw txMismatch();
  const found = await lookup(signature, deps);
  if (found?.value?.landed) return recoveredLanding(requestId, signature, found.value.err, deps);
  if (found?.value !== null) throw outcomeUnknown();
  const checkSlot = await expiredAt(blockhash, deps.startedAt, deps);
  if (checkSlot === null) throw outcomeUnknown();
  const again = await lookup(signature, deps);
  if (again?.value?.landed) return recoveredLanding(requestId, signature, again.value.err, deps);
  if (!notFoundSince(again, checkSlot)) throw outcomeUnknown();
  await remember(deps.db, signature, "expired", deps.now());
  throw orderExpired();
}

/**
 * Reads the order of one execute call and starts or joins its run: a live stored result returns, a run of this process
 * in flight is joined, a live expired marker throws ORDER_EXPIRED, and an order that is closed or missing goes to
 * `recover`. An open order whose bytes match (else TX_MISMATCH) is claimed (`claimOrder`): SWAP_PENDING when another
 * open order of its wallet has a started execute, OUTCOME_UNKNOWN when a live claim of another run holds it. The run
 * of a claimed order is registered in `inFlight` in the same step as the claim answer, and it ends its claim when it
 * ends. The answer comes wrapped, so the caller can release the per-request-id wait before the run ends.
 */
async function enter(requestId: string, bytes: Buffer, deps: SwapDeps): Promise<{ answer: Promise<SwapResult> }> {
  const now = deps.now();
  const order = await readOrder(deps.db, requestId, now);
  const done = order?.answer ?? null;
  if (done !== null && done !== "expired") return { answer: Promise.resolve(done) };
  const running = inFlight.get(requestId);
  if (running) return { answer: running.answer };
  if (done === "expired") throw orderExpired();
  if (!order || order.phase === "closed") return { answer: recover(requestId, bytes, deps) };
  if (!matchesOrder(bytes, order)) throw txMismatch();
  const claimed = await claimOrder(deps.db, order, now);
  if (claimed === "swap-pending") throw swapPending();
  if (claimed === "claimed") throw outcomeUnknown();
  const answer = run(requestId, base64(bytes), claimed, deps).finally(async () => {
    await releaseClaim(deps.db, claimed);
    inFlight.delete(requestId);
  });
  inFlight.set(requestId, { answer, order: claimed, db: deps.db });
  return { answer };
}

/**
 * Checks one execute call: the input checks, then `enter`. Calls of this process for one requestId enter one at a
 * time, so a second call finds the run that the first one started and joins it.
 */
async function submitOrder(input: { requestId: string; signedTransaction: string }, deps: SwapDeps): Promise<SwapResult> {
  const { requestId, signedTransaction } = input;
  if (!REQUEST_ID.test(requestId)) throw invalid("requestId is not valid");
  if (signedTransaction.length > MAX_TX_BASE64) throw invalid("signedTransaction is too large");
  const bytes = Buffer.from(signedTransaction, "base64");
  if (bytes.length > MAX_TX_BYTES) throw invalid("signedTransaction is too large");
  const ahead = entering.get(requestId) ?? Promise.resolve();
  const entered = ahead.then(() => enter(requestId, bytes, deps));
  const gate = entered.then(
    () => undefined,
    () => undefined,
  );
  entering.set(requestId, gate);
  void gate.then(() => {
    if (entering.get(requestId) === gate) entering.delete(requestId);
  });
  return (await entered).answer;
}

/**
 * Sends the user-signed order to Jupiter once.
 * A malformed `requestId` or a transaction over 4096 bytes throws INVALID_INPUT. A stored result returns at once,
 * with no Jupiter call, for 10 minutes, and an order found dead throws ORDER_EXPIRED for 10 minutes the same way.
 * A call for an order whose run is in flight in this process joins that run, even after the order's 2 minutes passed
 * or a settle pass found it dead, because the run can still land. A call on another replica, or after a restart, finds
 * the claim of that run and throws OUTCOME_UNKNOWN with no send, so two live processes never send an order at the same
 * time. A shutdown releases the claims of its runs (`releaseHolds`), and a claim of a killed process ends after
 * `CLAIM_LEASE_MS` (3 minutes). An order in the settle list, past its 2 minutes, takes the same checks and the same
 * status path as a pending order. A missing order takes the recovery path below. A transaction that does not parse,
 * changes the stored message or fee payer signature, or lacks a valid ed25519 signature by the order's wallet throws
 * TX_MISMATCH.
 * With no open order, no run and no stored result, as after the result's 10 minutes, `recover` answers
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
 * Waits for one swap call, then for the start statement of a settle pass (`beginSettle`). The call never waits for the
 * pass itself. A call that failed with BUSY starts no pass: the database most likely answers nothing, and a second
 * failed statement would only make the caller wait longer. The next call starts the pass.
 */
async function settleAfter<T>(call: Promise<T>, deps: SwapDeps): Promise<T> {
  let failure: unknown;
  try {
    return await call;
  } catch (err) {
    failure = err;
    throw err;
  } finally {
    if (!(failure instanceof AppError && failure.code === "BUSY")) await beginSettle(deps).started;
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
 * left the list meanwhile (ended or dropped) stays as it is: each change runs in one transaction that checks it.
 */
async function settleOne(order: SwapOrder, now: number, deps: SwapDeps): Promise<void> {
  const checkSlot = await expiredAt(order.blockhash, order.signedAt, deps);
  const found = checkSlot === null ? undefined : await lookup(order.payerSignature, deps);
  if (found?.value?.landed) await landed(order.requestId, order, found.value.err, deps);
  else if (checkSlot !== null && notFoundSince(found, checkSlot)) await expireOrder(deps.db, order.requestId, deps.now(), "settle");
  else if (now - (order.settleSince ?? now) >= SETTLE_GIVE_UP_MS) await giveUp(deps.db, order.requestId);
}

/**
 * One settle pass. First it moves the pending orders past their 2 minutes to the settle list and deletes what ended
 * (`tidySettle`), then it deletes the oldest 20 placing rows that a stopped process left and gives their counts back
 * (`sweepPlacings`). A database failure ends the pass. With an empty settle list the pass ends there, with no RPC call.
 * Else one block height read: when it fails, the whole pass ends with nothing dropped. An order whose
 * `lastValidBlockHeight` is at or above that height is not ready: it waits without an RPC call, and when it entered the
 * list 10 minutes or more before `now` (the time the pass started), it leaves with its counts kept, so a far-future
 * height never keeps an order for ever. The 20 oldest ready orders that no pass of another replica holds (`claimReady`)
 * then get one blockhash check and one status lookup each at most (`settleOne`). Orders that are not ready never take a
 * batch slot, so they cannot stall the orders behind them. A pass begins no order `SETTLE_BUDGET_MS` (90 seconds) or
 * more after its start, so it ends inside its lease, and the orders that are left wait for the next pass.
 */
async function settlePass(deps: SwapDeps, now: number): Promise<void> {
  const settling = await tidySettle(deps.db, now);
  await sweepPlacings(deps.db, now);
  if (!settling) return;
  const height = await deps.getBlockHeight();
  if (!Number.isSafeInteger(height)) throw new AppError("UPSTREAM_ERROR", "Solana RPC returned an invalid block height");
  await dropUnready(deps.db, height, now);
  const { claim, orders } = await claimReady(deps.db, height, now);
  const requestIds = orders.map((order) => order.requestId);
  settleHold = { db: deps.db, claim, requestIds };
  try {
    for (const order of orders) {
      if (deps.now() - now >= SETTLE_BUDGET_MS) break;
      await settleOne(order, now, deps);
    }
  } finally {
    await releaseSettle(deps.db, claim, requestIds);
    settleHold = null;
  }
}

/**
 * Starts the settle step of one call. `started` resolves once the start statement (`startSettle`) ran, before the first
 * step of the pass that it may allow, so a swap call waits for no cleanup of other orders. `done` resolves when the
 * pass ends. While a pass of this process runs, a call runs no statement and joins that pass. A pass runs only when the
 * shared start time allows it (5 seconds or more after the last pass of any replica), so a flood of calls costs one
 * block height read per 5 seconds at most. It never rejects: a failed pass goes to the server log with its error code
 * (a failed database step logged its own line), and its orders wait for the next pass.
 */
function beginSettle(deps: SwapDeps): { started: Promise<void>; done: Promise<void> } {
  const now = deps.now();
  if (settleRun) return { started: Promise.resolve(), done: settleRun };
  let markStarted = () => {};
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  const done: Promise<void> = settle(deps, now, () => markStarted()).finally(() => {
    if (settleRun === done) settleRun = null;
    markStarted();
  });
  settleRun = done;
  return { started, done };
}

/**
 * The start statement and, when it allows one, the pass. `passing` runs between the two. It never rejects.
 */
async function settle(deps: SwapDeps, now: number, passing: () => void): Promise<void> {
  try {
    if (!(await startSettle(deps.db, now))) return;
    passing();
    await settlePass(deps, now);
  } catch (err) {
    if (!(err instanceof AppError && err.code === "BUSY")) logSwap(`settle pass failed: ${err instanceof AppError ? err.code : "unexpected error"}`);
  }
}

/**
 * Runs the settle step of a call and waits for its pass, or returns the pass of this process that already runs, so
 * only one pass of a process runs at a time. Both swap calls start it when they end. It never rejects.
 */
export function settleOrders(deps: SwapDeps): Promise<void> {
  return beginSettle(deps).done;
}

/**
 * Ends every hold of this process on an order, for a shutdown: the claims of the execute runs in flight and the hold of
 * the running settle pass. Another replica can then take these orders at once, not only after their leases. A run that
 * lost its claim here calls Jupiter no more. It runs no statement when the process holds nothing, and it never rejects:
 * a failed release logs one line, and that hold then ends with its lease. Call it before `closeDb`.
 */
export async function releaseHolds(): Promise<void> {
  await Promise.all([
    ...[...inFlight.values()].map(({ db, order }) => releaseClaim(db, order)),
    settleHold && releaseSettle(settleHold.db, settleHold.claim, settleHold.requestIds),
  ]);
}

/**
 * Wires `SwapDeps` to the real modules, once per request, for both swap routes: the fee payer from
 * `FEE_PAYER_SECRET_KEY` and the RPC node from `SOLANA_RPC_URL` (CONFIG_MISSING when either is absent, so the swap
 * path never falls back to the public load-balanced endpoint, whose nodes can disagree), the swap state and the daily
 * caps in `database()` (CONFIG_MISSING without `DATABASE_URL`: at once in production, at the first database step
 * elsewhere, so an input error still answers first), 10 orders per wallet per UTC day, `SPONSOR_GLOBAL_DAILY_CAP`
 * (default 200) for all wallets, a loss limit of `FEE_PAYER_MAX_LOSS_LAMPORTS` (default 5000000) per order, and the
 * block height and the blockhash check at finalized commitment, the commitment the expiry rule needs.
 */
export function realSwapDeps(): SwapDeps {
  const feePayer = loadFeePayer();
  requireEnv("SOLANA_RPC_URL");
  const db = database() ?? NO_DATABASE;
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
    db,
  };
}

/**
 * The sizes of the swap state in `db`, for the tests: pending orders, live results and recovered answers, and orders
 * on the settle list.
 */
export function swapStateSize(db: Db): Promise<{ pending: number; results: number; settling: number }> {
  return storedSizes(db);
}

/**
 * Drops the swap state of this process: the runs in flight, the waits per request id and the settle pass with its hold.
 * The tables stay as they are.
 */
export function resetSwapState(): void {
  inFlight.clear();
  entering.clear();
  settleRun = null;
  settleHold = null;
}
