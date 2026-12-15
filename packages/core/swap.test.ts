import { after, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, createPublicKey, randomUUID, sign, verify } from "node:crypto";
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { PGlite } from "@electric-sql/pglite";
import { applySchemaSteps, type Db } from "./db.ts";
import { AppError } from "./http.ts";
import { checkStructure, type GuardResult } from "./guard.ts";
import { USDC_MINT, parseUsd, type ExecuteResult, type Order } from "./jupiter.ts";
import { createOrder, executeOrder, realSwapDeps, releaseHolds, resetSwapState as resetSwapModule, settleOrders, swapStateSize, type OrderInput, type SwapDeps } from "./swap.ts";
import { clearRateLimits } from "./rate-limit.ts";
import { openPlacing, tidySettle } from "./swap-orders.ts";
import { POST as orderRoute } from "../../apps/api/routes/swap-order.ts";
import { POST as executeRoute } from "../../apps/api/routes/swap-execute.ts";

const MINT = "XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ";
const JUPITER = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const DAY_MS = 86400000;
const NOW = Date.UTC(2026, 11, 11, 12);
const LAST_VALID = 1000;
const SLOT = 500;
const SUCCESS: ExecuteResult = { status: "Success", signature: null, code: 0, error: null };
const feePayer = Keypair.generate();
const user = Keypair.generate();
const wallet = user.publicKey.toBase58();
const GUARD_MESSAGE = "Swap transaction failed the fee payer check";
const PENDING = { code: "SWAP_PENDING", message: "Your last swap is not settled yet. Wait for it before you order again." };
const OPEN_LIMIT = { code: "SPONSOR_LIMIT", message: "This wallet has too many open orders" };
const UNKNOWN = { code: "OUTCOME_UNKNOWN", message: "Swap outcome is not known yet. Call execute again with the same requestId." };
const log = mock.method(console, "error", () => {});
const db = new PGlite();
await applySchemaSteps(db);

after(async () => {
  await db.close();
});

type OrderParams = Parameters<SwapDeps["getOrder"]>[0];
type Status = { landed: boolean; err: unknown } | null;
type Lookup = (signature: string) => Promise<Status>;
type Check = (blockhash: string) => Promise<boolean>;
type LookupAnswer = Awaited<ReturnType<SwapDeps["getSignatureStatus"]>>;
type CheckAnswer = Awaited<ReturnType<SwapDeps["isBlockhashValid"]>>;

/**
 * Test deps take a lookup and a blockhash check that answer the value only; `fake` adds the slot `SLOT` to each
 * answer. A test of the slot rule sets `deps.getSignatureStatus` or `deps.isBlockhashValid` itself.
 */
type FakeOver = Omit<Partial<SwapDeps>, "getSignatureStatus" | "isBlockhashValid"> & { getSignatureStatus?: Lookup; isBlockhashValid?: Check };

function b64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function unsignedTx(taker: string, programId = JUPITER, recentBlockhash = PublicKey.default.toBase58()): string {
  const ix = new TransactionInstruction({
    programId,
    keys: [{ pubkey: new PublicKey(taker), isSigner: true, isWritable: true }],
    data: Buffer.from([1]),
  });
  const message = new TransactionMessage({ payerKey: feePayer.publicKey, recentBlockhash, instructions: [ix] });
  return b64(new VersionedTransaction(message.compileToV0Message()).serialize());
}

function payerSignatureOf(transaction: string): string {
  return bs58.encode(VersionedTransaction.deserialize(Buffer.from(transaction, "base64")).signatures[0]);
}

function success(requestId: string, signature: string) {
  return { status: "Success", signature, code: 0, error: null, requestId };
}

function orderFor(p: OrderParams, programId = JUPITER): Order {
  return { transaction: unsignedTx(p.taker, programId), requestId: randomUUID(), outAmount: 4242n, lastValidBlockHeight: LAST_VALID, router: "metis" };
}

function fake(over: FakeOver = {}, programId = JUPITER) {
  const calls = {
    getOrder: [] as OrderParams[],
    execute: [] as { signedTransaction: string; requestId: string }[],
    checkLoss: 0,
    status: [] as string[],
    blockhash: [] as string[],
  };
  const orders: Order[] = [];
  const {
    getSignatureStatus = async (signature: string) => {
      calls.status.push(signature);
      return null;
    },
    isBlockhashValid = async (blockhash: string) => {
      calls.blockhash.push(blockhash);
      return false;
    },
    ...rest
  } = over;
  const deps: SwapDeps = {
    isStockMint: async (mint) => mint === MINT,
    getOrder: async (p) => {
      calls.getOrder.push(p);
      const order = orderFor(p, programId);
      orders.push(order);
      return order;
    },
    execute: async (p) => {
      calls.execute.push(p);
      return { ...SUCCESS, signature: payerSignatureOf(p.signedTransaction) };
    },
    feePayer,
    checkStructure,
    checkLoss: async () => {
      calls.checkLoss += 1;
      return { ok: true };
    },
    getBlockHeight: async () => LAST_VALID - 10,
    getSignatureStatus: async (signature) => ({ value: await getSignatureStatus(signature), slot: SLOT }),
    isBlockhashValid: async (blockhash) => ({ value: await isBlockhashValid(blockhash), slot: SLOT }),
    now: () => NOW,
    dailyCap: 10,
    globalDailyCap: 200,
    maxOpenOrders: Number.POSITIVE_INFINITY,
    startedAt: NOW,
    db,
    ...rest,
  };
  return { deps, calls, orders };
}

function buy(amount = "5", taker = wallet): OrderInput {
  return { wallet: taker, side: "buy", mint: MINT, amount };
}

function userSigned(transaction: string, signer = user): string {
  const tx = VersionedTransaction.deserialize(Buffer.from(transaction, "base64"));
  tx.sign([signer]);
  return b64(tx.serialize());
}

async function ordered(deps: SwapDeps, signer = user) {
  const order = await createOrder(buy("5", signer.publicKey.toBase58()), deps);
  return { ...order, signed: userSigned(order.transaction, signer) };
}

/**
 * Places an order whose message has its own blockhash. The fake gives every order of one wallet the same message, and
 * thus the same fee payer signature, so this order is the one that differs.
 */
async function orderedApart(deps: SwapDeps, signer = user) {
  const getOrder = async (p: OrderParams) => ({ ...orderFor(p), transaction: unsignedTx(p.taker, JUPITER, newWallet()) });
  return ordered({ ...deps, getOrder }, signer);
}

function ed25519Key(key: PublicKey) {
  return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(key.toBytes()).toString("base64url") }, format: "jwk" });
}

function newWallet(): string {
  return Keypair.generate().publicKey.toBase58();
}

/**
 * Clears the swap state of the module and empties the swap tables and the day counts of the test database, so every
 * deps object of a test sees the reset.
 */
async function resetSwapState(): Promise<void> {
  resetSwapModule();
  await db.exec("TRUNCATE swap_orders, swap_answers, daily_counts; UPDATE swap_settle SET last_pass_at = NULL");
}

/**
 * The number of cap keys of the newest UTC day in the day counts. The PostgreSQL day counts keep the days before for
 * 2 days, so the keys of the newest day are the caps that count now.
 */
async function capKeys(): Promise<number> {
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM daily_counts WHERE day = (SELECT max(day) FROM daily_counts)");
  return rows[0].n;
}

/**
 * The swap state sizes and the number of cap keys of the newest day.
 */
async function state() {
  return { caps: await capKeys(), ...(await swapStateSize(db)) };
}

function logged(): string[] {
  return log.mock.calls.map((call) => call.arguments.join(" "));
}

beforeEach(async () => {
  await resetSwapState();
  log.mock.resetCalls();
});

test("createOrder rejects a bad wallet, mint and amount", async () => {
  const { deps, calls } = fake();
  await assert.rejects(createOrder(buy("5", "abc"), deps), { code: "INVALID_INPUT" });
  await assert.rejects(createOrder({ ...buy(), side: "hold" as "buy" }, deps), { code: "INVALID_INPUT" });
  await assert.rejects(createOrder({ ...buy(), mint: newWallet() }, deps), { code: "UNKNOWN_MINT" });
  await assert.rejects(createOrder(buy("0.99"), deps), { code: "AMOUNT_TOO_SMALL" });
  await assert.rejects(createOrder({ ...buy("1.5"), side: "sell" }, deps), { code: "INVALID_INPUT" });
  assert.equal(calls.getOrder.length, 0);
});

test("createOrder takes a buy amount of 1 to 10000 USD with at most 6 decimals", async () => {
  const { deps, calls } = fake();
  for (const amount of ["5.1234567", "05", "1e3", " 5", "-5", "5.", ".5", "0x10", "10000.000001", "Infinity", ""]) {
    await assert.rejects(createOrder(buy(amount), deps), { code: "INVALID_INPUT" }, amount);
  }
  await assert.rejects(createOrder(buy("0"), deps), { code: "AMOUNT_TOO_SMALL" });
  for (const amount of ["1", "5.25", "1.000001", "10000"]) await createOrder(buy(amount), deps);
  assert.deepEqual(calls.getOrder.map((p) => p.amount), [1000000n, 5250000n, 1000001n, 10000000000n]);
});

test("createOrder checks the amount before the open orders and the caps, so a malformed amount takes no slot", async () => {
  const { deps, calls } = fake({ dailyCap: 1, maxOpenOrders: 1 });
  await createOrder(buy(), deps);
  await assert.rejects(createOrder(buy("1e3"), deps), { code: "INVALID_INPUT" });
  await assert.rejects(createOrder(buy("0.5"), deps), { code: "AMOUNT_TOO_SMALL" });
  await assert.rejects(createOrder({ ...buy(), side: "sell", amount: "1.5" }, deps), { code: "INVALID_INPUT" });
  await assert.rejects(createOrder(buy(), deps), OPEN_LIMIT);
  assert.equal(calls.getOrder.length, 1);
  assert.deepEqual(logged(), []);
});

test("createOrder answers a bad buy amount text with the message of parseUsd and keeps INVALID_INPUT", async () => {
  const { deps } = fake();
  for (const amount of ["1e3", "5.1234567", "05", ""]) {
    await assert.rejects(createOrder(buy(amount), deps), { code: "INVALID_INPUT", message: "amount must be a USD amount with at most 6 decimals" }, amount);
  }
});

test("createOrder takes the same buy amounts as parseUsd, to the raw unit", async () => {
  const texts = ["1", "5.25", "1.000001", "10000", "0", "0.99", "10000.000001", "10001", "5.", ".5", "1e1", "0x10", "-5", " 5", "05", "5.1234567", "", "9".repeat(400)];
  for (const text of texts) {
    const { deps, calls } = fake();
    let expected: { code: string } | bigint;
    try {
      expected = parseUsd(text);
    } catch (err) {
      expected = { code: (err as AppError).code };
    }
    if (typeof expected === "bigint") {
      await createOrder(buy(text), deps);
      assert.deepEqual(calls.getOrder.map((p) => p.amount), [expected], text);
    } else {
      await assert.rejects(createOrder(buy(text), deps), expected, text);
      assert.equal(calls.getOrder.length, 0, text);
    }
    await resetSwapState();
  }
});

test("createOrder takes a sell amount of 1 to the u64 maximum in raw token units", async () => {
  const { deps, calls } = fake();
  const sell = (amount: string): OrderInput => ({ ...buy(), side: "sell", amount });
  for (const amount of ["0", "01", "1.5", "-1", "1e3", " 1", "18446744073709551616", "99999999999999999999999", ""]) {
    await assert.rejects(createOrder(sell(amount), deps), { code: "INVALID_INPUT" }, amount);
  }
  await createOrder(sell("1"), deps);
  await createOrder(sell("18446744073709551615"), deps);
  assert.deepEqual(
    calls.getOrder.map((p) => [p.inputMint, p.outputMint, p.amount]),
    [
      [MINT, USDC_MINT, 1n],
      [MINT, USDC_MINT, 18446744073709551615n],
    ],
  );
});

test("createOrder asks for USDC to mint with the fee payer", async () => {
  const { deps, calls, orders } = fake();
  const result = await createOrder(buy("5"), deps);
  assert.deepEqual(calls.getOrder, [{ inputMint: USDC_MINT, outputMint: MINT, amount: 5000000n, taker: wallet, payer: feePayer.publicKey.toBase58() }]);
  assert.equal(result.requestId, orders[0].requestId);
  assert.equal(result.outAmount, "4242");
  assert.equal(result.lastValidBlockHeight, LAST_VALID);
});

test("createOrder signs as fee payer only", async () => {
  const { deps } = fake();
  const result = await createOrder(buy(), deps);
  const tx = VersionedTransaction.deserialize(Buffer.from(result.transaction, "base64"));
  const [payerSignature, userSignature] = tx.signatures;
  assert.ok(payerSignature.some((byte) => byte !== 0));
  assert.ok(verify(null, tx.message.serialize(), ed25519Key(feePayer.publicKey), payerSignature));
  assert.ok(userSignature.every((byte) => byte === 0));
  assert.equal(result.signature, bs58.encode(payerSignature));
});

test("createOrder guards the same transaction object that it signs", async () => {
  const seen: VersionedTransaction[] = [];
  const { deps } = fake({
    checkStructure: (tx, p) => {
      seen.push(tx);
      return checkStructure(tx, p);
    },
    checkLoss: async (tx) => {
      seen.push(tx);
      return { ok: true };
    },
  });
  const result = await createOrder(buy(), deps);
  assert.equal(seen.length, 2);
  assert.equal(seen[0], seen[1]);
  assert.equal(b64(seen[0].serialize()), result.transaction);
});

test("createOrder enforces the daily cap", async () => {
  let now = NOW;
  const { deps } = fake({ now: () => now });
  for (let i = 0; i < 10; i++) await createOrder(buy(), deps);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
  await createOrder(buy("5", newWallet()), deps);
  now += DAY_MS;
  await createOrder(buy(), deps);
});

test("createOrder resets the daily cap at UTC midnight", async () => {
  let now = Date.UTC(2026, 11, 11, 23, 59, 59, 999);
  const { deps } = fake({ dailyCap: 1, now: () => now });
  await createOrder(buy(), deps);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
  now += 1;
  await createOrder(buy(), deps);
});

test("createOrder enforces the global daily cap", async () => {
  const { deps } = fake({ globalDailyCap: 3 });
  for (let i = 0; i < 3; i++) await createOrder(buy("5", newWallet()), deps);
  await assert.rejects(createOrder(buy("5", newWallet()), deps), { code: "SPONSOR_LIMIT" });
});

test("createOrder does not spend the cap on a guard rejection", async () => {
  let verdict: GuardResult = { ok: false, reason: "fee payer would lose 9000000 lamports" };
  const { deps } = fake({ dailyCap: 1, globalDailyCap: 1, checkLoss: async () => verdict });
  for (let i = 0; i < 3; i++) await assert.rejects(createOrder(buy(), deps), { code: "GUARD_REJECTED" });
  verdict = { ok: true };
  await createOrder(buy(), deps);
});

test("createOrder gives the caps back when it fails before the fee payer signs", async () => {
  const upstream = async (): Promise<never> => {
    throw new AppError("UPSTREAM_ERROR", "down");
  };
  const noRoute = async (): Promise<never> => {
    throw new AppError("NO_ROUTE", "none");
  };
  const failures: [FakeOver, OrderInput, string][] = [
    [{}, { ...buy(), mint: USDC_MINT }, "UNKNOWN_MINT"],
    [{}, buy("0.5"), "AMOUNT_TOO_SMALL"],
    [{}, { ...buy(), side: "sell", amount: "0" }, "INVALID_INPUT"],
    [{ isStockMint: upstream }, buy(), "UPSTREAM_ERROR"],
    [{ getOrder: noRoute }, buy(), "NO_ROUTE"],
    [{ getOrder: async (p) => ({ ...orderFor(p), transaction: "AAAA" }) }, buy(), "UPSTREAM_ERROR"],
    [{ getOrder: async (p) => ({ ...orderFor(p), requestId: "bad id!" }) }, buy(), "UPSTREAM_ERROR"],
    [{ getOrder: async (p) => orderFor(p, MEMO) }, buy(), "GUARD_REJECTED"],
    [{ checkLoss: upstream }, buy(), "UPSTREAM_ERROR"],
  ];
  for (const [over, input, code] of failures) {
    await assert.rejects(createOrder(input, fake({ dailyCap: 1, globalDailyCap: 1, ...over }).deps), { code }, code);
  }
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 0, settling: 0 });
  await createOrder(buy(), fake({ dailyCap: 1, globalDailyCap: 1 }).deps);
});

test("createOrder gives back only its own count when other orders of the wallet stand", async () => {
  const { deps } = fake({ dailyCap: 2 });
  await createOrder(buy(), deps);
  await assert.rejects(createOrder(buy("0.5"), deps), { code: "AMOUNT_TOO_SMALL" });
  await createOrder(buy(), deps);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
});

test("createOrder keeps the caps spent after the fee payer signs, even when the swap fails", async () => {
  let status: Status = null;
  const first = fake({
    dailyCap: 1,
    globalDailyCap: 2,
    execute: async () => ({ status: "Failed", signature: null, code: -1005, error: "expired" }),
    getSignatureStatus: async () => status,
  });
  const a = await ordered(first.deps);
  const input = { requestId: a.requestId, signedTransaction: a.signed };
  await assert.rejects(executeOrder(input, first.deps), UNKNOWN);
  await assert.rejects(createOrder(buy(), first.deps), PENDING);
  status = { landed: true, err: { InstructionError: [0, { Custom: 1 }] } };
  assert.equal((await executeOrder(input, first.deps)).status, "Failed");
  await assert.rejects(createOrder(buy(), first.deps), { code: "SPONSOR_LIMIT" });
  const second = fake({
    dailyCap: 1,
    globalDailyCap: 2,
    execute: async () => {
      throw new AppError("UPSTREAM_ERROR", "timeout");
    },
  });
  const other = Keypair.generate();
  const b = await ordered(second.deps, other);
  await assert.rejects(executeOrder({ requestId: b.requestId, signedTransaction: b.signed }, second.deps), UNKNOWN);
  await assert.rejects(createOrder(buy("5", other.publicKey.toBase58()), second.deps), PENDING);
  await assert.rejects(createOrder(buy("5", newWallet()), second.deps), { code: "SPONSOR_LIMIT" });
});

test("createOrder lets exactly 10 of 11 parallel calls through", async () => {
  const { deps, calls } = fake();
  const settled = await Promise.allSettled(Array.from({ length: 11 }, () => createOrder(buy(), deps)));
  assert.equal(settled.filter((s) => s.status === "fulfilled").length, 10);
  const rejected = settled.filter((s): s is PromiseRejectedResult => s.status === "rejected");
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, "SPONSOR_LIMIT");
  assert.equal(calls.getOrder.length, 10);
});

test("createOrder lets exactly 3 of 4 parallel calls from different wallets through the global cap", async () => {
  const { deps } = fake({ globalDailyCap: 3 });
  const settled = await Promise.allSettled(Array.from({ length: 4 }, () => createOrder(buy("5", newWallet()), deps)));
  assert.equal(settled.filter((s) => s.status === "fulfilled").length, 3);
});

test("createOrder answers BUSY, asks Jupiter nothing and frees the open slot when the database fails", async () => {
  const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
  const down: Db = {
    query: async () => {
      throw refused;
    },
    transaction: async () => {
      throw refused;
    },
  };
  const { deps, calls } = fake({ maxOpenOrders: 1, db: down });
  await assert.rejects(createOrder(buy(), deps), { code: "BUSY", message: "Service is busy, try again later" });
  assert.equal(calls.getOrder.length, 0);
  assert.deepEqual(logged(), ["swap: order failed (ECONNREFUSED)"]);
  await createOrder(buy(), { ...deps, db });
  assert.equal(calls.getOrder.length, 1);
});

test("an unexpected error of a swap step logs its stack frames once and never its message", async () => {
  const broken: Db = {
    query: async () => {
      throw new TypeError("no route to db.internal.example");
    },
    transaction: async () => {
      throw new TypeError("no route to db.internal.example");
    },
  };
  const { deps } = fake({ db: broken });
  const stacks = () => logged().filter((line) => line.includes("\n"));
  await assert.rejects(createOrder(buy(), deps), { code: "BUSY" });
  const first = stacks();
  assert.equal(first.length, 1, logged().join("; "));
  for (const stack of first) assert.match(stack, /^swap: TypeError at\n\s+at /);
  await assert.rejects(createOrder(buy(), deps), { code: "BUSY" });
  assert.deepEqual(stacks(), first);
  assert.deepEqual(
    logged().filter((line) => !line.includes("\n")),
    ["swap: order failed (TypeError)", "swap: order failed (TypeError)"],
  );
  assert.ok(!logged().some((line) => line.includes("db.internal.example")));
});

test("on a new database, the swap store makes its tables, and the caps hold under parallel calls and survive a restart", async () => {
  const fresh = new PGlite();
  try {
    const { deps, calls } = fake({ dailyCap: 3, globalDailyCap: 4, db: fresh });
    const settled = await Promise.allSettled(Array.from({ length: 5 }, () => createOrder(buy(), deps)));
    assert.equal(settled.filter((s) => s.status === "fulfilled").length, 3);
    assert.deepEqual(
      settled.flatMap((s) => (s.status === "rejected" ? [s.reason.code] : [])),
      ["SPONSOR_LIMIT", "SPONSOR_LIMIT"],
    );
    resetSwapModule();
    const restarted = { ...deps };
    await assert.rejects(createOrder(buy(), restarted), { code: "SPONSOR_LIMIT" });
    await createOrder(buy("5", newWallet()), restarted);
    await assert.rejects(createOrder(buy("5", newWallet()), restarted), { code: "SPONSOR_LIMIT" });
    assert.equal(calls.getOrder.length, 4);
  } finally {
    await fresh.close();
  }
});

test("a wallet holds at most 2 open orders, in pending or the settle list, and a sent one with an unknown outcome blocks it", async () => {
  let now = NOW;
  const { deps, calls } = fake({
    now: () => now,
    maxOpenOrders: 2,
    execute: async () => {
      throw new AppError("UPSTREAM_ERROR", "timeout");
    },
  });
  const a = await ordered(deps);
  await createOrder(buy(), deps);
  await assert.rejects(createOrder(buy(), deps), OPEN_LIMIT);
  assert.equal(calls.getOrder.length, 2);
  now += 120000;
  await assert.rejects(createOrder(buy(), deps), OPEN_LIMIT);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 2 });
  await createOrder(buy("5", newWallet()), deps);
  await assert.rejects(executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps), UNKNOWN);
  await assert.rejects(createOrder(buy(), deps), PENDING);
  assert.equal(calls.getOrder.length, 3);
});

test("a sent order with an unknown outcome blocks a new order of its wallet until it lands or is called dead", async () => {
  let now = NOW;
  let height = LAST_VALID - 10;
  let status: Status = null;
  const { deps, calls } = fake({
    now: () => now,
    getBlockHeight: async () => height,
    getSignatureStatus: async () => status,
    execute: async () => {
      throw new AppError("UPSTREAM_ERROR", "timeout");
    },
  });
  const a = await ordered(deps);
  await assert.rejects(executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps), UNKNOWN);
  await assert.rejects(createOrder(buy(), deps), PENDING);
  assert.equal(calls.getOrder.length, 1);
  await createOrder(buy("5", newWallet()), deps);
  status = { landed: true, err: null };
  await executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps);
  await createOrder(buy(), deps);
  status = null;
  const other = Keypair.generate();
  const b = await ordered(deps, other);
  await assert.rejects(executeOrder({ requestId: b.requestId, signedTransaction: b.signed }, deps), UNKNOWN);
  now += 120000;
  await settleOrders(deps);
  assert.equal((await swapStateSize(db)).settling, 3);
  await assert.rejects(createOrder(buy("5", other.publicKey.toBase58()), deps), PENDING);
  now += 90000;
  height = LAST_VALID + 1;
  await assert.rejects(executeOrder({ requestId: b.requestId, signedTransaction: b.signed }, deps), { code: "ORDER_EXPIRED" });
  await createOrder(buy("5", other.publicKey.toBase58()), deps);
});

test("another signed order of a wallet answers SWAP_PENDING at execute while its sent swap is unresolved, and runs once that swap lands", async () => {
  let status: Status = null;
  let timeout = true;
  const sent: string[] = [];
  const { deps } = fake({
    getSignatureStatus: async () => status,
    execute: async (p) => {
      sent.push(p.requestId);
      if (timeout) throw new AppError("UPSTREAM_ERROR", "timeout");
      return { ...SUCCESS, signature: payerSignatureOf(p.signedTransaction) };
    },
  });
  const a = await ordered(deps);
  const b = await orderedApart(deps);
  const c = await ordered(deps, Keypair.generate());
  assert.notEqual(a.signature, b.signature);
  await assert.rejects(executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps), UNKNOWN);
  await assert.rejects(executeOrder({ requestId: b.requestId, signedTransaction: b.signed }, deps), PENDING);
  await assert.rejects(createOrder(buy(), deps), PENDING);
  timeout = false;
  assert.deepEqual(await executeOrder({ requestId: c.requestId, signedTransaction: c.signed }, deps), success(c.requestId, c.signature));
  status = { landed: true, err: null };
  assert.deepEqual(await executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps), success(a.requestId, a.signature));
  status = null;
  assert.deepEqual(await executeOrder({ requestId: b.requestId, signedTransaction: b.signed }, deps), success(b.requestId, b.signature));
  assert.deepEqual(sent, [a.requestId, c.requestId, b.requestId]);
});

test("a double click cannot order or execute a second swap of the wallet while the first execute run waits for its lookup", async () => {
  let gate = false;
  let waiting = false;
  let release = () => {};
  const sent: string[] = [];
  const { deps } = fake({
    getSignatureStatus: async () => {
      if (gate) {
        waiting = true;
        await new Promise<void>((resolve) => (release = resolve));
      }
      return null;
    },
    execute: async (p) => {
      sent.push(p.requestId);
      throw new AppError("UPSTREAM_ERROR", "timeout");
    },
  });
  const a = await ordered(deps);
  const b = await orderedApart(deps);
  gate = true;
  const first = executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps);
  await until(() => waiting);
  await assert.rejects(createOrder(buy(), deps), PENDING);
  await assert.rejects(executeOrder({ requestId: b.requestId, signedTransaction: b.signed }, deps), PENDING);
  await createOrder(buy("5", newWallet()), deps);
  gate = false;
  release();
  await assert.rejects(first, UNKNOWN);
  assert.deepEqual(sent, [a.requestId]);
});

test("a wallet's parallel orders count while they are placed, so 2 of 3 pass", async () => {
  const { deps, calls } = fake({ maxOpenOrders: 2 });
  const settled = await Promise.allSettled([1, 2, 3].map(() => createOrder(buy(), deps)));
  assert.deepEqual(
    settled.map((s) => (s.status === "fulfilled" ? "ok" : s.reason.message)),
    ["ok", "ok", OPEN_LIMIT.message],
  );
  assert.equal(calls.getOrder.length, 2);
  await createOrder(buy("5", newWallet()), deps);
});

test("an order that fails before the fee payer signs frees its open slot", async () => {
  let fail = true;
  const { deps } = fake({
    maxOpenOrders: 1,
    getOrder: async (p) => {
      if (fail) throw new AppError("NO_ROUTE", "none");
      return orderFor(p);
    },
  });
  await assert.rejects(createOrder(buy(), deps), { code: "NO_ROUTE" });
  fail = false;
  await createOrder(buy(), deps);
  await assert.rejects(createOrder(buy(), deps), OPEN_LIMIT);
});

test("createOrder stores nothing when the guard rejects", async () => {
  const loss = fake({ checkLoss: async () => ({ ok: false, reason: "simulation failed" }) });
  await assert.rejects(createOrder(buy(), loss.deps), { code: "GUARD_REJECTED" });
  const structure = fake({}, MEMO);
  await assert.rejects(createOrder(buy(), structure.deps), { code: "GUARD_REJECTED" });
  assert.equal(structure.calls.checkLoss, 0);
  for (const { orders, deps } of [loss, structure]) {
    const signedTransaction = userSigned(orders[0].transaction);
    await assert.rejects(executeOrder({ requestId: orders[0].requestId, signedTransaction }, deps), { code: "ORDER_NOT_FOUND" });
  }
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 0, settling: 0 });
});

test("executeOrder rejects an unknown requestId", async () => {
  const { deps, calls } = fake();
  await assert.rejects(executeOrder({ requestId: randomUUID(), signedTransaction: "AAAA" }, deps), { code: "ORDER_NOT_FOUND" });
  assert.equal(calls.execute.length, 0);
});

test("with no order and no stored result, executeOrder answers a landed swap from its fee payer signature, without Jupiter or the caps", async () => {
  let now = NOW;
  const reads: string[] = [];
  let status: Status = { landed: true, err: null };
  const { deps, calls } = fake({
    now: () => now,
    dailyCap: 1,
    getSignatureStatus: async (signature) => {
      reads.push(signature);
      return status;
    },
  });
  const a = await ordered(deps);
  await resetSwapState();
  const input = { requestId: a.requestId, signedTransaction: a.signed };
  assert.deepEqual(await executeOrder(input, deps), success(a.requestId, a.signature));
  assert.deepEqual(await executeOrder(input, deps), success(a.requestId, a.signature));
  assert.deepEqual(reads, [a.signature]);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  assert.equal(calls.execute.length, 0);
  now += 600000;
  assert.deepEqual(await executeOrder(input, deps), success(a.requestId, a.signature));
  assert.deepEqual(reads, [a.signature, a.signature]);
  status = { landed: true, err: { InstructionError: [0, "x"] } };
  const b = await ordered(deps);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
  await resetSwapState();
  const failed = await executeOrder({ requestId: b.requestId, signedTransaction: b.signed }, deps);
  assert.deepEqual(failed, { status: "Failed", signature: b.signature, code: null, error: "The swap failed", requestId: b.requestId });
  assert.ok(logged().includes(`swap: order ${b.requestId} landed with error {"InstructionError":[0,"x"]}`));
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  await createOrder(buy(), deps);
  status = { landed: true, err: null };
  const c = await ordered(fake({ now: () => now }).deps, Keypair.generate());
  const done = await executeOrder({ requestId: c.requestId, signedTransaction: c.signed }, deps);
  now += 600000;
  assert.deepEqual(await executeOrder({ requestId: c.requestId, signedTransaction: c.signed }, deps), done);
  assert.equal(calls.execute.length, 0);
});

test("with no order, a fee payer signature that has not landed answers OUTCOME_UNKNOWN until the dead rule holds, then ORDER_EXPIRED", async () => {
  let now = NOW;
  const { deps, calls } = fake({ now: () => now });
  const a = await ordered(deps);
  await resetSwapState();
  const input = { requestId: a.requestId, signedTransaction: a.signed };
  const seen = { reads: 0, checks: 0 };
  let answers: (LookupAnswer | "fail")[] = [];
  let check: CheckAnswer = { value: false, slot: 100 };
  deps.getSignatureStatus = async () => {
    const answer = answers[seen.reads];
    seen.reads += 1;
    if (answer === "fail") throw new AppError("UPSTREAM_ERROR", "rpc down");
    return answer;
  };
  deps.isBlockhashValid = async () => {
    seen.checks += 1;
    return check;
  };
  const notFound = (slot: number | null): LookupAnswer => ({ value: null, slot });
  const processed: LookupAnswer = { value: { landed: false, err: null }, slot: 100 };
  const expired: CheckAnswer = { value: false, slot: 100 };
  const steps: [number, (LookupAnswer | "fail")[], CheckAnswer, string, number, number][] = [
    [0, [processed], expired, "OUTCOME_UNKNOWN", 1, 0],
    [0, ["fail"], expired, "OUTCOME_UNKNOWN", 1, 0],
    [90000, [processed], expired, "OUTCOME_UNKNOWN", 1, 0],
    [90000, ["fail"], expired, "OUTCOME_UNKNOWN", 1, 0],
    [89999, [notFound(100)], expired, "OUTCOME_UNKNOWN", 1, 0],
    [90000, [notFound(100)], { value: true, slot: 100 }, "OUTCOME_UNKNOWN", 1, 1],
    [90000, [notFound(100)], { value: false, slot: null }, "OUTCOME_UNKNOWN", 1, 1],
    [90000, [notFound(100), notFound(99)], expired, "OUTCOME_UNKNOWN", 2, 1],
    [90000, [notFound(100), notFound(null)], expired, "OUTCOME_UNKNOWN", 2, 1],
    [90000, [notFound(100), processed], expired, "OUTCOME_UNKNOWN", 2, 1],
    [90000, [notFound(100), "fail"], expired, "OUTCOME_UNKNOWN", 2, 1],
    [90000, [notFound(100), notFound(100)], expired, "ORDER_EXPIRED", 2, 1],
  ];
  for (const [age, list, answer, code, reads, checks] of steps) {
    now = NOW + age;
    answers = list;
    check = answer;
    seen.reads = 0;
    seen.checks = 0;
    const label = `${age} ${JSON.stringify(list)} ${JSON.stringify(answer)}`;
    await assert.rejects(executeOrder(input, deps), code === "OUTCOME_UNKNOWN" ? UNKNOWN : { code }, label);
    assert.deepEqual([seen.reads, seen.checks], [reads, checks], label);
  }
  seen.reads = 0;
  seen.checks = 0;
  await assert.rejects(executeOrder({ requestId: randomUUID(), signedTransaction: a.signed }, deps), { code: "ORDER_EXPIRED" });
  assert.deepEqual([seen.reads, seen.checks], [0, 0]);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  assert.equal(calls.execute.length, 0);
});

test("with no order, a process start that is not a number never lets the dead rule run", async () => {
  const { deps, calls } = fake({ now: () => NOW + 600000, startedAt: Number.NaN });
  const a = await ordered(deps);
  await resetSwapState();
  await assert.rejects(executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps), UNKNOWN);
  assert.deepEqual([calls.status.length, calls.blockhash.length], [1, 0]);
});

test("with no order, a landing that the second lookup finds answers its result, and the store answers any requestId with no RPC call", async () => {
  const { deps } = fake({ now: () => NOW + 90000 });
  const a = await ordered(deps);
  await resetSwapState();
  let reads = 0;
  deps.getSignatureStatus = async () => {
    reads += 1;
    return reads === 1 ? { value: null, slot: 100 } : { value: { landed: true, err: null }, slot: 100 };
  };
  deps.isBlockhashValid = async () => ({ value: false, slot: 100 });
  assert.deepEqual(await executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps), success(a.requestId, a.signature));
  const other = randomUUID();
  assert.deepEqual(await executeOrder({ requestId: other, signedTransaction: a.signed }, deps), success(other, a.signature));
  assert.equal(reads, 2);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
});

test("with no order for the requestId, the transaction of an order in pending or the settle list answers TX_MISMATCH with no RPC call", async () => {
  let now = NOW;
  const { deps, calls } = fake({ now: () => now });
  const a = await ordered(deps);
  const input = { requestId: randomUUID(), signedTransaction: a.signed };
  await assert.rejects(executeOrder(input, deps), { code: "TX_MISMATCH" });
  now += 120000;
  await settleOrders(deps);
  assert.equal((await swapStateSize(db)).settling, 1);
  await assert.rejects(executeOrder(input, deps), { code: "TX_MISMATCH" });
  assert.deepEqual([calls.status.length, calls.blockhash.length, calls.execute.length], [0, 0, 0]);
});

test("twin orders share one fee payer signature, and the stored landed answer of one twin wins over the held-order check of the other", async () => {
  const { deps, calls } = fake();
  const a = await ordered(deps);
  const b = await ordered(deps);
  assert.equal(a.signed, b.signed);
  assert.deepEqual(await executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps), success(a.requestId, a.signature));
  const reads = calls.status.length;
  const other = randomUUID();
  assert.deepEqual(await executeOrder({ requestId: other, signedTransaction: b.signed }, deps), success(other, b.signature));
  assert.deepEqual([calls.status.length - reads, calls.blockhash.length, calls.execute.length], [0, 0, 1]);
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 1, settling: 0 });
});

test("with no order for the requestId, a swap that this process finished answers its stored result with no RPC call", async () => {
  let now = NOW;
  const { deps, calls } = fake({ now: () => now });
  const a = await ordered(deps);
  assert.deepEqual(await executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps), success(a.requestId, a.signature));
  now += 90000;
  const reads = calls.status.length;
  const other = randomUUID();
  assert.deepEqual(await executeOrder({ requestId: other, signedTransaction: a.signed }, deps), success(other, a.signature));
  assert.deepEqual([calls.status.length, calls.blockhash.length, calls.execute.length], [reads, 0, 1]);
});

test("with no order, a transaction without a valid fee payer signature on account key 0 answers ORDER_NOT_FOUND with no RPC call", async () => {
  const { deps, calls } = fake();
  const a = await ordered(deps);
  const b = await ordered(deps, Keypair.generate());
  await resetSwapState();
  const other = Keypair.generate();
  const otherMessage = new TransactionMessage({ payerKey: other.publicKey, recentBlockhash: PublicKey.default.toBase58(), instructions: [] }).compileToV0Message();
  const otherSigned = new VersionedTransaction(otherMessage);
  otherSigned.sign([other]);
  const payerKey = createPrivateKey({
    key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(feePayer.publicKey.toBytes()).toString("base64url"), d: Buffer.from(feePayer.secretKey.subarray(0, 32)).toString("base64url") },
    format: "jwk",
  });
  const payerOnOther = new VersionedTransaction(otherMessage);
  payerOnOther.signatures[0] = sign(null, otherMessage.serialize(), payerKey);
  assert.ok(verify(null, otherMessage.serialize(), ed25519Key(feePayer.publicKey), payerOnOther.signatures[0]));
  const swapped = VersionedTransaction.deserialize(Buffer.from(b.signed, "base64"));
  swapped.signatures[0] = bs58.decode(a.signature);
  const zero = VersionedTransaction.deserialize(Buffer.from(b.signed, "base64"));
  zero.signatures[0] = new Uint8Array(64);
  const transactions = ["AAAA", b64(otherSigned.serialize()), b64(payerOnOther.serialize()), b64(swapped.serialize()), b64(zero.serialize())];
  for (const signedTransaction of transactions) {
    await assert.rejects(executeOrder({ requestId: b.requestId, signedTransaction }, deps), { code: "ORDER_NOT_FOUND" });
  }
  assert.deepEqual([calls.status.length, calls.execute.length], [0, 0]);
  await assert.rejects(executeOrder({ requestId: b.requestId, signedTransaction: b.signed }, deps), UNKNOWN);
  assert.deepEqual(calls.status, [b.signature]);
});

test("a recovered result answers only the transaction it was read for, never another one sent with the same requestId", async () => {
  const reads: string[] = [];
  const statuses = new Map<string, Status>();
  const { deps } = fake({
    getSignatureStatus: async (signature) => {
      reads.push(signature);
      return statuses.get(signature) ?? null;
    },
  });
  const mine = await ordered(deps);
  const other = await ordered(deps, Keypair.generate());
  statuses.set(mine.signature, { landed: true, err: null });
  statuses.set(other.signature, { landed: true, err: { InstructionError: [0, "x"] } });
  await resetSwapState();
  const failed = await executeOrder({ requestId: mine.requestId, signedTransaction: other.signed }, deps);
  assert.equal(failed.status, "Failed");
  assert.deepEqual(await executeOrder({ requestId: mine.requestId, signedTransaction: mine.signed }, deps), success(mine.requestId, mine.signature));
  assert.deepEqual(await executeOrder({ requestId: mine.requestId, signedTransaction: mine.signed }, deps), success(mine.requestId, mine.signature));
  assert.deepEqual(reads, [other.signature, mine.signature]);
});

test("recovered answers fill at most 1000 places in the result store", async () => {
  const reads: string[] = [];
  const { deps } = fake({
    globalDailyCap: 2000,
    getSignatureStatus: async (signature) => {
      reads.push(signature);
      return { landed: true, err: null };
    },
  });
  const orders = [];
  for (let i = 0; i < 1001; i++) orders.push(await ordered(deps, Keypair.generate()));
  await resetSwapState();
  for (const order of orders) await executeOrder({ requestId: randomUUID(), signedTransaction: order.signed }, deps);
  assert.equal((await swapStateSize(db)).results, 1000);
  await executeOrder({ requestId: randomUUID(), signedTransaction: orders[1000].signed }, deps);
  await executeOrder({ requestId: randomUUID(), signedTransaction: orders[999].signed }, deps);
  assert.equal(reads.length, 1002);
});

test("executeOrder rejects a malformed requestId or a transaction over 4096 bytes", async () => {
  const { deps, calls } = fake();
  const { requestId, signed } = await ordered(deps);
  for (const id of ["", "a b", "../x", "x".repeat(101)]) {
    await assert.rejects(executeOrder({ requestId: id, signedTransaction: signed }, deps), { code: "INVALID_INPUT" }, id);
  }
  for (const big of [Buffer.alloc(4097, 1).toString("base64"), "!".repeat(6000)]) {
    await assert.rejects(executeOrder({ requestId, signedTransaction: big }, deps), { code: "INVALID_INPUT" });
  }
  const largest = Buffer.alloc(4096, 1).toString("base64");
  await assert.rejects(executeOrder({ requestId, signedTransaction: largest }, deps), { code: "TX_MISMATCH" });
  assert.equal(calls.execute.length, 0);
});

test("executeOrder rejects a changed message", async () => {
  const { deps, calls } = fake();
  const { requestId, transaction } = await ordered(deps);
  const tx = VersionedTransaction.deserialize(Buffer.from(transaction, "base64"));
  tx.message.recentBlockhash = newWallet();
  tx.sign([user]);
  await assert.rejects(executeOrder({ requestId, signedTransaction: b64(tx.serialize()) }, deps), { code: "TX_MISMATCH" });
  assert.equal(calls.execute.length, 0);
});

test("executeOrder rejects a fee payer signature that differs from the stored one", async () => {
  const { deps, calls } = fake();
  const { requestId, transaction } = await ordered(deps);
  const tx = VersionedTransaction.deserialize(Buffer.from(transaction, "base64"));
  tx.signatures[0] = new Uint8Array(64).fill(7);
  tx.sign([user]);
  await assert.rejects(executeOrder({ requestId, signedTransaction: b64(tx.serialize()) }, deps), { code: "TX_MISMATCH" });
  assert.equal(calls.execute.length, 0);
});

test("executeOrder rejects a transaction it cannot parse", async () => {
  const { deps, calls } = fake();
  const { requestId, signed } = await ordered(deps);
  const trailing = b64(Buffer.concat([Buffer.from(signed, "base64"), Buffer.from([0])]));
  for (const signedTransaction of ["", "AAAA", "!!!!", signed.slice(0, 100), trailing]) {
    await assert.rejects(executeOrder({ requestId, signedTransaction }, deps), { code: "TX_MISMATCH" }, signedTransaction);
  }
  assert.equal(calls.execute.length, 0);
});

test("executeOrder sends Jupiter the bytes it checked, not the text it received", async () => {
  const { deps, calls } = fake();
  const { requestId, signed } = await ordered(deps);
  await executeOrder({ requestId, signedTransaction: `${signed}AAAA` }, deps);
  assert.deepEqual(calls.execute, [{ signedTransaction: signed, requestId }]);
});

test("executeOrder rejects a transaction the user did not sign", async () => {
  const { deps, calls } = fake();
  const { requestId, transaction } = await ordered(deps);
  await assert.rejects(executeOrder({ requestId, signedTransaction: transaction }, deps), { code: "TX_MISMATCH" });
  assert.equal(calls.execute.length, 0);
});

test("executeOrder ends an expired order that never landed, then answers ORDER_EXPIRED with no RPC call", async () => {
  let now = NOW;
  let height = Number.NaN;
  let heightReads = 0;
  const { deps, calls } = fake({
    now: () => now,
    getBlockHeight: async () => {
      heightReads += 1;
      return height;
    },
  });
  const { requestId, signed } = await ordered(deps);
  const input = { requestId, signedTransaction: signed };
  await assert.rejects(executeOrder(input, deps), { code: "UPSTREAM_ERROR" });
  now += 90000;
  height = LAST_VALID + 1;
  await assert.rejects(executeOrder(input, deps), { code: "ORDER_EXPIRED" });
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  const reads = calls.status.length + heightReads;
  await assert.rejects(executeOrder(input, deps), { code: "ORDER_EXPIRED" });
  assert.equal(calls.status.length + heightReads, reads);
  assert.equal(calls.execute.length, 0);
});

test("executeOrder reports a swap that lands between the first lookup and the expired height read", async () => {
  let now = NOW;
  const statuses: Status[] = [null, { landed: true, err: null }];
  const { deps, calls } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => LAST_VALID + 1,
    getSignatureStatus: async () => statuses.shift() ?? null,
  });
  const { requestId, signed, signature } = await ordered(deps);
  now += 90000;
  assert.deepEqual(await executeOrder({ requestId, signedTransaction: signed }, deps), { status: "Success", signature, code: 0, error: null, requestId });
  assert.equal(calls.execute.length, 0);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
});

test("executeOrder keeps an expired order when the lookup after the height read fails or is processed", async () => {
  const seconds: Lookup[] = [
    async () => {
      throw new AppError("UPSTREAM_ERROR", "rpc down");
    },
    async () => ({ landed: false, err: null }),
  ];
  for (const second of seconds) {
    await resetSwapState();
    let now = NOW;
    let lookups = 0;
    const { deps } = fake({
      now: () => now,
      getBlockHeight: async () => LAST_VALID + 1,
      getSignatureStatus: (signature) => {
        lookups += 1;
        return lookups === 1 ? Promise.resolve(null) : second(signature);
      },
    });
    const { requestId, signed } = await ordered(deps);
    now += 90000;
    await assert.rejects(executeOrder({ requestId, signedTransaction: signed }, deps), UNKNOWN);
    assert.equal(lookups, 2);
    assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
  }
});

test("executeOrder still sends an order at its last valid block height", async () => {
  const { deps, calls } = fake({ getBlockHeight: async () => LAST_VALID });
  const { requestId, signed, signature } = await ordered(deps);
  assert.deepEqual(await executeOrder({ requestId, signedTransaction: signed }, deps), success(requestId, signature));
  assert.equal(calls.execute.length, 1);
});

test("executeOrder keeps an expired order whose outcome is unknown and reports it once the signature lands", async () => {
  let lookup: Lookup = async () => {
    throw new AppError("UPSTREAM_ERROR", "rpc down");
  };
  const { deps, calls } = fake({ getSignatureStatus: (signature) => lookup(signature), getBlockHeight: async () => LAST_VALID + 1 });
  const { requestId, signed, signature } = await ordered(deps);
  const input = { requestId, signedTransaction: signed };
  await assert.rejects(executeOrder(input, deps), UNKNOWN);
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
  lookup = async () => ({ landed: false, err: null });
  await assert.rejects(executeOrder(input, deps), UNKNOWN);
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
  lookup = async () => ({ landed: true, err: null });
  assert.deepEqual(await executeOrder(input, deps), { status: "Success", signature, code: 0, error: null, requestId });
  assert.equal(calls.execute.length, 0);
});

test("executeOrder calls Jupiter once for a repeated requestId", async () => {
  const { deps, calls } = fake();
  const { requestId, signed, signature } = await ordered(deps);
  const first = await executeOrder({ requestId, signedTransaction: signed }, deps);
  const second = await executeOrder({ requestId, signedTransaction: signed }, deps);
  assert.deepEqual(first, success(requestId, signature));
  assert.deepEqual(second, first);
  assert.deepEqual(calls.execute, [{ signedTransaction: signed, requestId }]);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 1, settling: 0 });
});

test("executeOrder calls Jupiter once for parallel calls", async () => {
  const { deps, calls } = fake();
  const { requestId, signed, signature } = await ordered(deps);
  const [a, b] = await Promise.all([
    executeOrder({ requestId, signedTransaction: signed }, deps),
    executeOrder({ requestId, signedTransaction: signed }, deps),
  ]);
  assert.deepEqual(a, success(requestId, signature));
  assert.deepEqual(b, a);
  assert.equal(calls.execute.length, 1);
});

test("executeOrder lets a retry through when Jupiter gives no result", async () => {
  let runs = 0;
  const { deps } = fake({
    execute: async () => {
      runs += 1;
      if (runs === 1) throw new AppError("UPSTREAM_ERROR", "timeout");
      return SUCCESS;
    },
  });
  const { requestId, signed, signature } = await ordered(deps);
  await assert.rejects(executeOrder({ requestId, signedTransaction: signed }, deps), UNKNOWN);
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
  assert.deepEqual(await executeOrder({ requestId, signedTransaction: signed }, deps), success(requestId, signature));
  assert.equal(runs, 2);
});

test("a failed block height read answers UPSTREAM_ERROR before the first send and OUTCOME_UNKNOWN after it", async () => {
  let heightDown = true;
  let sent = 0;
  const { deps } = fake({
    getBlockHeight: async () => {
      if (heightDown) throw new AppError("UPSTREAM_ERROR", "rpc down");
      return LAST_VALID - 10;
    },
    execute: async () => {
      sent += 1;
      throw new AppError("UPSTREAM_ERROR", "timeout");
    },
  });
  const { requestId, signed } = await ordered(deps);
  const input = { requestId, signedTransaction: signed };
  await assert.rejects(executeOrder(input, deps), { code: "UPSTREAM_ERROR", message: "rpc down" });
  assert.equal(sent, 0);
  heightDown = false;
  await assert.rejects(executeOrder(input, deps), UNKNOWN);
  assert.equal(sent, 1);
  heightDown = true;
  await assert.rejects(executeOrder(input, deps), UNKNOWN);
  assert.equal(sent, 1);
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
});

test("swap state drops old cap days, orders after 2 minutes and results after 10 minutes", async () => {
  let now = NOW;
  const { deps } = fake({ now: () => now });
  const done = await ordered(deps);
  await executeOrder({ requestId: done.requestId, signedTransaction: done.signed }, deps);
  const open = await orderedApart(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 1, settling: 0 });
  now += 119999;
  await assert.rejects(executeOrder({ requestId: randomUUID(), signedTransaction: open.signed }, deps), { code: "TX_MISMATCH" });
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 1, settling: 0 });
  now += 1;
  await assert.rejects(executeOrder({ requestId: randomUUID(), signedTransaction: open.signed }, deps), { code: "TX_MISMATCH" });
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 1, settling: 1 });
  now = NOW + 600000;
  await assert.rejects(executeOrder({ requestId: done.requestId, signedTransaction: "AAAA" }, deps), { code: "ORDER_NOT_FOUND" });
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 1 });
  now = NOW + DAY_MS;
  await createOrder(buy("5", newWallet()), deps);
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
});

test("a guard rejection logs its reason and keeps the response message generic", async () => {
  const reason = `fee payer would lose 9000000 lamports ${"x".repeat(300)}`;
  await assert.rejects(createOrder(buy(), fake({ checkLoss: async () => ({ ok: false, reason }) }).deps), { code: "GUARD_REJECTED", message: GUARD_MESSAGE });
  await assert.rejects(createOrder(buy(), fake({}, MEMO).deps), { code: "GUARD_REJECTED", message: GUARD_MESSAGE });
  const lines = logged();
  assert.equal(lines.length, 2);
  assert.ok(lines[0].startsWith("swap: guard rejected: fee payer would lose 9000000 lamports"));
  assert.ok(lines[0].length <= "swap: ".length + 200);
  assert.ok(lines[1].startsWith(`swap: guard rejected: program ${MEMO.toBase58()} is not allowed`));
});

test("executeOrder never returns Jupiter's error text and logs it, cut to 200 characters", async () => {
  const upstreamText = `Simulation failed: custom program error 0x1771 ${"y".repeat(400)}`;
  const failed = fake({ execute: async () => ({ status: "Failed", signature: null, code: -1005, error: upstreamText }) });
  const a = await ordered(failed.deps);
  await assert.rejects(executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, failed.deps), UNKNOWN);
  const lines = logged();
  assert.equal(lines.length, 1);
  assert.ok(lines[0].startsWith(`swap: order ${a.requestId} failed with code -1005: Simulation failed: custom program error 0x1771`));
  assert.ok(lines[0].length <= "swap: ".length + 200);
  const succeeded = fake({ execute: async () => ({ ...SUCCESS, error: "note from upstream" }) });
  const b = await ordered(succeeded.deps, Keypair.generate());
  assert.equal((await executeOrder({ requestId: b.requestId, signedTransaction: b.signed }, succeeded.deps)).error, null);
});

test("executeOrder returns Success without a Jupiter call when the payer signature already landed", async () => {
  const { deps, calls } = fake({ getSignatureStatus: async () => ({ landed: true, err: null }) });
  const { requestId, signed, signature } = await ordered(deps);
  const expected = { status: "Success", signature, code: 0, error: null, requestId };
  assert.deepEqual(await executeOrder({ requestId, signedTransaction: signed }, deps), expected);
  assert.deepEqual(await executeOrder({ requestId, signedTransaction: signed }, deps), expected);
  assert.equal(calls.execute.length, 0);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 1, settling: 0 });
});

test("executeOrder returns Failed without a Jupiter call when the payer signature landed with an error", async () => {
  const err = { InstructionError: [3, { Custom: 6001 }] };
  const { deps, calls } = fake({ getSignatureStatus: async () => ({ landed: true, err }) });
  const { requestId, signed, signature } = await ordered(deps);
  const result = await executeOrder({ requestId, signedTransaction: signed }, deps);
  assert.deepEqual(result, { status: "Failed", signature, code: null, error: "The swap failed", requestId });
  assert.equal(calls.execute.length, 0);
  assert.deepEqual(logged(), [`swap: order ${requestId} landed with error {"InstructionError":[3,{"Custom":6001}]}`]);
});

test("executeOrder reports a landed swap even after its block height passed", async () => {
  const { deps, calls } = fake({ getSignatureStatus: async () => ({ landed: true, err: null }), getBlockHeight: async () => LAST_VALID + 50 });
  const { requestId, signed, signature } = await ordered(deps);
  assert.deepEqual(await executeOrder({ requestId, signedTransaction: signed }, deps), { status: "Success", signature, code: 0, error: null, requestId });
  assert.equal(calls.execute.length, 0);
});

test("executeOrder looks up the payer signature and calls Jupiter when it is not found or the lookup fails", async () => {
  const lookups: Lookup[] = [
    async () => null,
    async () => {
      throw new AppError("UPSTREAM_ERROR", "rpc down");
    },
  ];
  for (const getSignatureStatus of lookups) {
    await resetSwapState();
    const { deps, calls } = fake({ getSignatureStatus });
    const { requestId, signed, signature } = await ordered(deps);
    assert.deepEqual(await executeOrder({ requestId, signedTransaction: signed }, deps), success(requestId, signature));
    assert.equal(calls.execute.length, 1);
  }
  const { deps, calls } = fake();
  const { requestId, signed, signature } = await ordered(deps);
  await executeOrder({ requestId, signedTransaction: signed }, deps);
  assert.deepEqual(calls.status, [signature]);
});

test("executeOrder keeps a processed order without a Jupiter call while its block height is valid", async () => {
  let status: { landed: boolean; err: unknown } | null = { landed: false, err: null };
  const { deps, calls } = fake({ getSignatureStatus: async () => status });
  const { requestId, signed, signature } = await ordered(deps);
  const input = { requestId, signedTransaction: signed };
  await assert.rejects(executeOrder(input, deps), UNKNOWN);
  assert.equal(calls.execute.length, 0);
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
  status = { landed: true, err: null };
  assert.deepEqual(await executeOrder(input, deps), { status: "Success", signature, code: 0, error: null, requestId });
  assert.equal(calls.execute.length, 0);
});

test("executeOrder keeps the order on every Jupiter failure code and answers the landing a later call finds", async () => {
  for (const code of [-1, -2, -3, -1000, -1001, -1002, -1003, -1004, -1005, -2000, -9999]) {
    await resetSwapState();
    let landed = false;
    let sent = 0;
    const { deps } = fake({
      dailyCap: 1,
      execute: async () => {
        sent += 1;
        return { status: "Failed", signature: null, code, error: "Failed to land" };
      },
      getSignatureStatus: async () => (landed ? { landed: true, err: null } : null),
    });
    const { requestId, signed, signature } = await ordered(deps);
    const input = { requestId, signedTransaction: signed };
    await assert.rejects(executeOrder(input, deps), UNKNOWN, String(code));
    assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
    landed = true;
    assert.deepEqual(await executeOrder(input, deps), { status: "Success", signature, code: 0, error: null, requestId });
    assert.equal(sent, 1);
    assert.deepEqual(await state(), { caps: 2, pending: 0, results: 1, settling: 0 });
    await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
  }
});

test("after a Jupiter -2 answer, thirty retries send nothing more and end in ORDER_EXPIRED once the dead rule holds", async () => {
  let now = NOW;
  let height = LAST_VALID - 10;
  let sends = 0;
  const { deps, calls } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => height,
    execute: async () => {
      sends += 1;
      return { status: "Failed", signature: null, code: -2, error: "invalid signed transaction" };
    },
  });
  const { requestId, signed } = await ordered(deps);
  const input = { requestId, signedTransaction: signed };
  await assert.rejects(executeOrder(input, deps), UNKNOWN);
  for (let i = 0; i < 30; i++) {
    now += 3000;
    await assert.rejects(executeOrder(input, deps), UNKNOWN, `retry ${i}`);
  }
  assert.equal(sends, 1);
  assert.equal(calls.status.length, 31);
  height = LAST_VALID + 1;
  await assert.rejects(executeOrder(input, deps), { code: "ORDER_EXPIRED" });
  assert.equal(sends, 1);
  await createOrder(buy(), deps);
});

test("a Jupiter -1005 whose signature never lands ends by the dead rule with ORDER_EXPIRED and one refund", async () => {
  let now = NOW;
  let height = LAST_VALID - 10;
  let sent = 0;
  const { deps } = fake({
    now: () => now,
    dailyCap: 1,
    globalDailyCap: 1,
    getBlockHeight: async () => height,
    execute: async () => {
      sent += 1;
      return { status: "Failed", signature: null, code: -1005, error: "expired" };
    },
  });
  const { requestId, signed } = await ordered(deps);
  const input = { requestId, signedTransaction: signed };
  await assert.rejects(executeOrder(input, deps), UNKNOWN);
  await assert.rejects(createOrder(buy(), deps), PENDING);
  await assert.rejects(createOrder(buy("5", newWallet()), deps), { code: "SPONSOR_LIMIT" });
  now += 90000;
  height = LAST_VALID + 1;
  await assert.rejects(executeOrder(input, deps), { code: "ORDER_EXPIRED" });
  await assert.rejects(executeOrder(input, deps), { code: "ORDER_EXPIRED" });
  assert.equal(sent, 1);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  await createOrder(buy(), deps);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
});

test("executeOrder always answers the order's payer signature and logs a different one from Jupiter", async () => {
  for (const jupiter of [null, "same", "5ig1111111111111111111111111111111111111111111111111111111111111111111"]) {
    await resetSwapState();
    log.mock.resetCalls();
    const { deps } = fake({
      execute: async (p) => ({ ...SUCCESS, signature: jupiter === "same" ? payerSignatureOf(p.signedTransaction) : jupiter }),
    });
    const { requestId, signed, signature } = await ordered(deps);
    const input = { requestId, signedTransaction: signed };
    assert.deepEqual(await executeOrder(input, deps), success(requestId, signature), String(jupiter));
    assert.deepEqual(await executeOrder(input, deps), success(requestId, signature), String(jupiter));
    const expected = jupiter === null || jupiter === "same" ? [] : [`swap: order ${requestId} got another signature from Jupiter`];
    assert.deepEqual(logged(), expected, String(jupiter));
  }
});

test("executeOrder rejects a user signature that does not verify, and accepts the real one later", async () => {
  const { deps, calls } = fake();
  const { requestId, transaction, signed, signature: payerSignature } = await ordered(deps);
  const forged = VersionedTransaction.deserialize(Buffer.from(transaction, "base64"));
  for (const signature of [new Uint8Array(64).fill(5), forged.signatures[0]]) {
    forged.signatures[1] = signature;
    await assert.rejects(executeOrder({ requestId, signedTransaction: b64(forged.serialize()) }, deps), { code: "TX_MISMATCH" });
  }
  assert.equal(calls.execute.length, 0);
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
  assert.deepEqual(await executeOrder({ requestId, signedTransaction: signed }, deps), success(requestId, payerSignature));
  assert.equal(calls.execute.length, 1);
});

test("executeOrder joins a running execute even after the order's 2 minutes passed", async () => {
  let now = NOW;
  let sent = 0;
  let release: (result: ExecuteResult) => void = () => {};
  const { deps } = fake({
    now: () => now,
    execute: () => {
      sent += 1;
      return new Promise<ExecuteResult>((resolve) => {
        release = resolve;
      });
    },
  });
  const { requestId, signed, signature } = await ordered(deps);
  const input = { requestId, signedTransaction: signed };
  const first = executeOrder(input, deps);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent, 1);
  now += 120000;
  const second = executeOrder(input, deps);
  release(SUCCESS);
  assert.deepEqual(await second, success(requestId, signature));
  assert.deepEqual(await first, success(requestId, signature));
  assert.equal(sent, 1);
});

test("a newline or other control character in upstream text never reaches the log line", async () => {
  const error = "line one\nswap: forged line\r\u0000\u001b[31m\u2028end";
  const { deps } = fake({ execute: async () => ({ status: "Failed", signature: null, code: -1005, error }) });
  const { requestId, signed } = await ordered(deps);
  await assert.rejects(executeOrder({ requestId, signedTransaction: signed }, deps), UNKNOWN);
  const lines = logged();
  assert.equal(lines.length, 1);
  assert.doesNotMatch(lines[0], /[\p{Cc}\p{Zl}\p{Zp}]/u);
  assert.ok(lines[0].endsWith("line one swap: forged line   [31m end"));
});

test("settling gives the caps back for orders that never land", async () => {
  let now = NOW;
  let height = LAST_VALID - 10;
  const { deps, calls } = fake({ now: () => now, globalDailyCap: 10, getBlockHeight: async () => height });
  const victim = newWallet();
  for (let i = 0; i < 10; i++) await createOrder(buy("5", victim), deps);
  await assert.rejects(createOrder(buy("5", victim), deps), { code: "SPONSOR_LIMIT" });
  await assert.rejects(createOrder(buy("5", newWallet()), deps), { code: "SPONSOR_LIMIT" });
  now += 120000;
  height = LAST_VALID + 1;
  await settleOrders(deps);
  assert.equal(calls.status.length, 10);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 10, settling: 0 });
  await createOrder(buy("5", victim), deps);
  await createOrder(buy("5", newWallet()), deps);
});

test("settling keeps the count of an order that landed, with or without an error", async () => {
  const landed: Status[] = [
    { landed: true, err: null },
    { landed: true, err: { InstructionError: [0, { Custom: 1 }] } },
  ];
  for (const status of landed) {
    await resetSwapState();
    let now = NOW;
    const { deps } = fake({ now: () => now, dailyCap: 1, getBlockHeight: async () => LAST_VALID + 1, getSignatureStatus: async () => status });
    await createOrder(buy(), deps);
    now += 120000;
    await settleOrders(deps);
    assert.deepEqual(await state(), { caps: 2, pending: 0, results: 1, settling: 0 });
    await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
  }
});

test("settling gives up on an unknown order 10 minutes after it entered the list and keeps the count", async () => {
  let now = NOW;
  let lookup: Lookup = async () => {
    throw new AppError("UPSTREAM_ERROR", "rpc down");
  };
  const { deps } = fake({ now: () => now, dailyCap: 1, getBlockHeight: async () => LAST_VALID + 1, getSignatureStatus: (s) => lookup(s) });
  await createOrder(buy(), deps);
  now += 120000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 1 });
  now += 595000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 1 });
  now += 5000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 0 });
  lookup = async () => null;
  now += 5000;
  await settleOrders(deps);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
});

test("a short RPC outage never drops an order from the settle list", async () => {
  let now = NOW;
  let down = true;
  const { deps } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => LAST_VALID + 1,
    getSignatureStatus: async () => {
      if (down) throw new AppError("UPSTREAM_ERROR", "rpc down");
      return null;
    },
  });
  const garbage = { requestId: "bad id!", signedTransaction: "" };
  await createOrder(buy(), deps);
  now += 120000;
  for (let call = 0; call < 3; call++) {
    await assert.rejects(executeOrder(garbage, deps), { code: "INVALID_INPUT" });
    await settleOrders(deps);
    assert.equal((await swapStateSize(db)).settling, 1, `call ${call}`);
    now += 5000;
  }
  down = false;
  await assert.rejects(executeOrder(garbage, deps), { code: "INVALID_INPUT" });
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  await createOrder(buy(), deps);
});

test("settling waits on a processed order and gives the caps back once it is not found", async () => {
  let now = NOW;
  let status: Status = { landed: false, err: null };
  const { deps } = fake({ now: () => now, dailyCap: 1, getBlockHeight: async () => LAST_VALID + 1, getSignatureStatus: async () => status });
  await createOrder(buy(), deps);
  now += 120000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 1 });
  status = null;
  now += 5000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
});

test("settling waits while the block height is still valid, without a lookup", async () => {
  let now = NOW;
  let height = LAST_VALID;
  const { deps, calls } = fake({ now: () => now, dailyCap: 1, getBlockHeight: async () => height });
  await createOrder(buy(), deps);
  now += 120000;
  await settleOrders(deps);
  assert.equal(calls.status.length, 0);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 1 });
  height = LAST_VALID + 1;
  now += 5000;
  await settleOrders(deps);
  assert.equal(calls.status.length, 1);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
});

test("an order that expires through execute gives the caps back", async () => {
  let now = NOW;
  const { deps } = fake({ now: () => now, dailyCap: 1, globalDailyCap: 1, getBlockHeight: async () => LAST_VALID + 1 });
  const { requestId, signed } = await ordered(deps);
  now += 90000;
  await assert.rejects(executeOrder({ requestId, signedTransaction: signed }, deps), { code: "ORDER_EXPIRED" });
  await createOrder(buy("5", newWallet()), deps);
});

test("an order that expires through execute and through a settle pass is refunded once", async () => {
  let now = NOW;
  let lookups = 0;
  let releaseRun: (status: Status) => void = () => {};
  const { deps, calls } = fake({
    now: () => now,
    globalDailyCap: 2,
    getBlockHeight: async () => LAST_VALID + 1,
    getSignatureStatus: () => {
      lookups += 1;
      if (lookups > 1) return Promise.resolve(null);
      return new Promise<Status>((resolve) => {
        releaseRun = resolve;
      });
    },
  });
  const a = await ordered(deps);
  const running = executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps);
  await until(() => lookups === 1);
  now += 120000;
  await assert.rejects(createOrder(buy(), deps), PENDING);
  await createOrder(buy("5", newWallet()), deps);
  await settleOrders(deps);
  assert.equal(lookups, 2);
  releaseRun(null);
  await assert.rejects(running, { code: "ORDER_EXPIRED" });
  await createOrder(buy(), deps);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
  assert.equal(calls.execute.length, 0);
});

test("a settle pass never refunds an order whose execute has a final result", async () => {
  let now = NOW;
  const heights = [LAST_VALID, LAST_VALID + 1];
  let lookups = 0;
  let releaseExecute: (result: ExecuteResult) => void = () => {};
  let releaseLookup: (status: Status) => void = () => {};
  const { deps } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => heights.shift() ?? LAST_VALID + 1,
    getSignatureStatus: () => {
      lookups += 1;
      if (lookups === 1) return Promise.resolve(null);
      return new Promise<Status>((resolve) => {
        releaseLookup = resolve;
      });
    },
    execute: () =>
      new Promise<ExecuteResult>((resolve) => {
        releaseExecute = resolve;
      }),
  });
  const a = await ordered(deps);
  const running = executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps);
  await new Promise((resolve) => setImmediate(resolve));
  now += 120000;
  const pass = settleOrders(deps);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lookups, 2);
  releaseExecute(SUCCESS);
  assert.deepEqual(await running, success(a.requestId, a.signature));
  releaseLookup(null);
  await pass;
  assert.equal(await capKeys(), 2);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
});

test("the settling list keeps at most 1000 orders and drops the oldest without a refund, even during its lookup", async () => {
  let now = NOW;
  let lookups = 0;
  let releaseOldest: (status: Status) => void = () => {};
  const { deps } = fake({
    now: () => now,
    dailyCap: 2000,
    globalDailyCap: 2000,
    getBlockHeight: async () => LAST_VALID + 1,
    getSignatureStatus: () => {
      lookups += 1;
      if (lookups > 1) return Promise.resolve(null);
      return new Promise<Status>((resolve) => {
        releaseOldest = resolve;
      });
    },
  });
  for (let i = 0; i < 1000; i++) await createOrder(buy(), deps);
  now += 120000;
  const pass = settleOrders(deps);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lookups, 1);
  await createOrder(buy(), deps);
  now += 120000;
  assert.equal(await tidySettle(db, now), true);
  assert.equal((await swapStateSize(db)).settling, 1000);
  releaseOldest(null);
  await pass;
  for (let next = 0; next < 50; next++) {
    now += 5000;
    await settleOrders(deps);
  }
  assert.equal((await swapStateSize(db)).settling, 0);
  deps.dailyCap = 1;
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
  deps.dailyCap = 2;
  await createOrder(buy(), deps);
});

test("a settle pass reads the block height once and looks up at most 20 orders", async () => {
  let now = NOW;
  let heightReads = 0;
  const { deps, calls } = fake({
    now: () => now,
    dailyCap: 100,
    globalDailyCap: 100,
    getBlockHeight: async () => {
      heightReads += 1;
      return LAST_VALID + 1;
    },
  });
  for (let i = 0; i < 25; i++) await createOrder(buy(), deps);
  now += 120000;
  await settleOrders(deps);
  assert.deepEqual([heightReads, calls.status.length, (await swapStateSize(db)).settling], [1, 20, 5]);
  now += 5000;
  await settleOrders(deps);
  assert.deepEqual([heightReads, calls.status.length, (await swapStateSize(db)).settling], [2, 25, 0]);
});

test("a settle pass takes its 20 from the orders past their height and drops a far-future order after 10 minutes, never while the height read fails", async () => {
  let now = NOW;
  let lastValid = 10 ** 9;
  let heightDown = false;
  const { deps, calls } = fake({
    now: () => now,
    dailyCap: 100,
    globalDailyCap: 100,
    getBlockHeight: async () => {
      if (heightDown) throw new AppError("UPSTREAM_ERROR", "rpc down");
      return LAST_VALID + 1;
    },
    getOrder: async (p) => ({ ...orderFor(p), lastValidBlockHeight: lastValid }),
  });
  for (let i = 0; i < 20; i++) await createOrder(buy(), deps);
  lastValid = LAST_VALID;
  await createOrder(buy(), deps);
  now += 120000;
  await settleOrders(deps);
  assert.deepEqual([calls.blockhash.length, calls.status.length], [1, 1]);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 1, settling: 20 });
  now += 595000;
  await settleOrders(deps);
  assert.equal((await swapStateSize(db)).settling, 20);
  now += 5000;
  heightDown = true;
  await settleOrders(deps);
  assert.equal((await swapStateSize(db)).settling, 20);
  assert.deepEqual(logged(), ["swap: settle pass failed: UPSTREAM_ERROR"]);
  heightDown = false;
  now += 5000;
  await settleOrders(deps);
  assert.equal((await swapStateSize(db)).settling, 0);
  assert.deepEqual([calls.blockhash.length, calls.status.length], [1, 1]);
  deps.dailyCap = 20;
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
  deps.dailyCap = 21;
  await createOrder(buy(), deps);
});

test("a ready order still unknown at its first check is checked again after 10 quiet minutes, and refunded when dead, never dropped unchecked", async () => {
  let now = NOW;
  let valid = true;
  let checks = 0;
  const { deps, calls } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => LAST_VALID + 1,
    isBlockhashValid: async () => {
      checks += 1;
      return valid;
    },
  });
  await createOrder(buy(), deps);
  now += 120000;
  await settleOrders(deps);
  assert.equal(checks, 1);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 1 });
  valid = false;
  now += 600000;
  await settleOrders(deps);
  assert.deepEqual([checks, calls.status.length], [2, 1]);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  await createOrder(buy(), deps);
});

test("a ready order still unknown at its check after 10 minutes leaves the list with its counts kept", async () => {
  let now = NOW;
  let checks = 0;
  const { deps } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => LAST_VALID + 1,
    isBlockhashValid: async () => {
      checks += 1;
      return true;
    },
  });
  await createOrder(buy(), deps);
  now += 120000;
  await settleOrders(deps);
  now += 600000;
  await settleOrders(deps);
  assert.equal(checks, 2);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 0 });
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
});

test("only one settle pass runs at a time", async () => {
  let now = NOW;
  let heightReads = 0;
  const { deps } = fake({
    now: () => now,
    getBlockHeight: async () => {
      heightReads += 1;
      return LAST_VALID + 1;
    },
  });
  await createOrder(buy(), deps);
  now += 120000;
  const first = settleOrders(deps);
  const second = settleOrders(deps);
  assert.equal(first, second);
  await first;
  assert.equal(heightReads, 1);
});

test("a failed settle pass is logged, never rejects, and keeps its orders", async () => {
  let now = NOW;
  let readHeight: () => Promise<number> = async () => {
    throw new AppError("UPSTREAM_ERROR", "rpc down");
  };
  const { deps } = fake({ now: () => now, dailyCap: 1, getBlockHeight: () => readHeight() });
  await createOrder(buy(), deps);
  now += 120000;
  await settleOrders(deps);
  assert.deepEqual(logged(), ["swap: settle pass failed: UPSTREAM_ERROR"]);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 1 });
  readHeight = async () => LAST_VALID + 1;
  now += 5000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
});

test("createOrder and executeOrder start a settle pass in the background and never wait for it", async () => {
  let now = NOW;
  let heightReads = 0;
  let releaseHeight: (height: number) => void = () => {};
  const { deps } = fake({
    now: () => now,
    dailyCap: 2,
    getBlockHeight: () => {
      heightReads += 1;
      return new Promise<number>((resolve) => {
        releaseHeight = resolve;
      });
    },
  });
  await createOrder(buy(), deps);
  now += 120000;
  await createOrder(buy(), deps);
  await until(() => heightReads === 1);
  releaseHeight(LAST_VALID + 1);
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 1, settling: 0 });
  now += 120000;
  await assert.rejects(executeOrder({ requestId: randomUUID(), signedTransaction: "AAAA" }, deps), { code: "ORDER_NOT_FOUND" });
  await until(() => heightReads === 2);
  releaseHeight(LAST_VALID + 1);
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 2, settling: 0 });
});

test("a swap that lands after a settle pass gave its caps back takes them again", async () => {
  let now = NOW;
  const heights = [LAST_VALID];
  let releaseExecute: (result: ExecuteResult) => void = () => {};
  const { deps } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => heights.shift() ?? LAST_VALID + 1,
    execute: () =>
      new Promise<ExecuteResult>((resolve) => {
        releaseExecute = resolve;
      }),
  });
  const a = await ordered(deps);
  const running = executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps);
  await new Promise((resolve) => setImmediate(resolve));
  now += 120000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  const joined = executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps);
  releaseExecute(SUCCESS);
  assert.deepEqual(await running, success(a.requestId, a.signature));
  assert.deepEqual(await joined, success(a.requestId, a.signature));
  assert.equal(await capKeys(), 2);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
});

test("a swap that lands after midnight takes its caps again on the UTC day of the order, not on the new day", async () => {
  let now = Date.UTC(2026, 11, 11, 23, 59);
  const heights = [LAST_VALID];
  let releaseExecute: (result: ExecuteResult) => void = () => {};
  const { deps } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => heights.shift() ?? LAST_VALID + 1,
    execute: () =>
      new Promise<ExecuteResult>((resolve) => {
        releaseExecute = resolve;
      }),
  });
  const a = await ordered(deps);
  const running = executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps);
  await new Promise((resolve) => setImmediate(resolve));
  now += 120000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  releaseExecute(SUCCESS);
  assert.deepEqual(await running, success(a.requestId, a.signature));
  assert.equal(await capKeys(), 2);
  await createOrder(buy(), deps);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
});

test("a settle pass that finds a landed swap after execute gave its caps back takes them again", async () => {
  let now = NOW;
  let lookups = 0;
  const waiting: ((status: Status) => void)[] = [];
  const { deps } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => LAST_VALID + 1,
    getSignatureStatus: () => {
      lookups += 1;
      if (lookups === 3) return Promise.resolve(null);
      return new Promise<Status>((resolve) => waiting.push(resolve));
    },
  });
  const a = await ordered(deps);
  const input = { requestId: a.requestId, signedTransaction: a.signed };
  const running = executeOrder(input, deps);
  now += 120000;
  const pass = settleOrders(deps);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(waiting.length, 2);
  waiting[0](null);
  await assert.rejects(running, { code: "ORDER_EXPIRED" });
  assert.equal(await capKeys(), 0);
  waiting[1]({ landed: true, err: null });
  await pass;
  assert.equal(await capKeys(), 2);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
  assert.equal((await executeOrder(input, deps)).status, "Success");
});

test("executeOrder runs an order from the settle list through the same status path", async () => {
  const cases: [Status | undefined, string, number, number][] = [
    [{ landed: true, err: null }, "Success", 2, 0],
    [null, "ORDER_EXPIRED", 0, 0],
    [undefined, "OUTCOME_UNKNOWN", 2, 1],
  ];
  for (const [status, expected, caps, settling] of cases) {
    await resetSwapState();
    let now = NOW;
    const { deps, calls } = fake({
      now: () => now,
      dailyCap: 1,
      getBlockHeight: async () => LAST_VALID + 1,
      getSignatureStatus: async () => {
        if (status === undefined) throw new AppError("UPSTREAM_ERROR", "rpc down");
        return status;
      },
    });
    const a = await ordered(deps);
    now += 120000;
    const outcome = await executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps).then(
      (result) => result.status,
      (err: AppError) => err.code,
    );
    assert.equal(outcome, expected);
    assert.equal(calls.execute.length, 0);
    assert.deepEqual([await capKeys(), (await swapStateSize(db)).settling], [caps, settling], expected);
  }
  await resetSwapState();
  const { deps } = fake({ now: () => NOW + 120000 });
  const b = await createOrder(buy(), fake().deps);
  await assert.rejects(executeOrder({ requestId: b.requestId, signedTransaction: b.transaction }, deps), { code: "TX_MISMATCH" });
  assert.equal((await swapStateSize(db)).settling, 1);
});

test("a repeat execute of an order found dead answers ORDER_EXPIRED for 10 minutes, and after that from the chain", async () => {
  let now = NOW;
  const { deps, calls } = fake({ now: () => now, getBlockHeight: async () => LAST_VALID + 1 });
  const a = await ordered(deps);
  const b = await ordered(deps, Keypair.generate());
  const inputs = [a, b].map((order) => ({ requestId: order.requestId, signedTransaction: order.signed }));
  now += 90000;
  await assert.rejects(executeOrder(inputs[0], deps), { code: "ORDER_EXPIRED" });
  now += 120000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 2, settling: 0 });
  const reads = calls.status.length;
  for (const input of inputs) await assert.rejects(executeOrder(input, deps), { code: "ORDER_EXPIRED" });
  assert.equal(calls.status.length, reads);
  now += 600000;
  for (const input of inputs) await assert.rejects(executeOrder(input, deps), { code: "ORDER_EXPIRED" });
  assert.deepEqual([calls.status.length - reads, calls.execute.length], [4, 0]);
});

test("settle passes start at most once per 5 seconds", async () => {
  let now = NOW;
  let heightReads = 0;
  const { deps } = fake({
    now: () => now,
    getBlockHeight: async () => {
      heightReads += 1;
      throw new AppError("UPSTREAM_ERROR", "rpc down");
    },
  });
  const garbage = { requestId: "bad id!", signedTransaction: "" };
  await createOrder(buy(), deps);
  now += 120000;
  for (let i = 0; i < 50; i++) await assert.rejects(executeOrder(garbage, deps), { code: "INVALID_INPUT" });
  await settleOrders(deps);
  assert.equal(heightReads, 1);
  now += 4999;
  await assert.rejects(executeOrder(garbage, deps), { code: "INVALID_INPUT" });
  await settleOrders(deps);
  assert.equal(heightReads, 1);
  now += 1;
  await assert.rejects(executeOrder(garbage, deps), { code: "INVALID_INPUT" });
  await settleOrders(deps);
  assert.equal(heightReads, 2);
});

test("a run that finds its order dead returns the landed result a settle pass stored meanwhile", async () => {
  let now = NOW;
  let lookups = 0;
  const waiting: ((status: Status) => void)[] = [];
  const { deps, calls } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => LAST_VALID + 1,
    getSignatureStatus: () => {
      lookups += 1;
      if (lookups === 1) return Promise.resolve(null);
      return new Promise<Status>((resolve) => waiting.push(resolve));
    },
  });
  const a = await ordered(deps);
  const input = { requestId: a.requestId, signedTransaction: a.signed };
  const expected = { status: "Success", signature: a.signature, code: 0, error: null, requestId: a.requestId };
  now += 120000;
  const running = executeOrder(input, deps);
  await new Promise((resolve) => setImmediate(resolve));
  const pass = settleOrders(deps);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(waiting.length, 2);
  waiting[1]({ landed: true, err: null });
  await pass;
  assert.deepEqual(await executeOrder(input, deps), expected);
  waiting[0](null);
  assert.deepEqual(await running, expected);
  assert.deepEqual(await executeOrder(input, deps), expected);
  assert.equal(calls.execute.length, 0);
  assert.equal(await capKeys(), 2);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
});

test("a late Jupiter answer never replaces the landed result a settle pass stored", async () => {
  let now = NOW;
  let height = LAST_VALID;
  let lookups = 0;
  let releaseExecute: (result: ExecuteResult) => void = () => {};
  const { deps } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => height,
    getSignatureStatus: async () => {
      lookups += 1;
      return lookups === 1 ? null : { landed: true, err: null };
    },
    execute: () =>
      new Promise<ExecuteResult>((resolve) => {
        releaseExecute = resolve;
      }),
  });
  const a = await ordered(deps);
  const input = { requestId: a.requestId, signedTransaction: a.signed };
  const expected = { status: "Success", signature: a.signature, code: 0, error: null, requestId: a.requestId };
  const running = executeOrder(input, deps);
  await new Promise((resolve) => setImmediate(resolve));
  now += 120000;
  height = LAST_VALID + 1;
  await settleOrders(deps);
  assert.deepEqual(await executeOrder(input, deps), expected);
  releaseExecute({ status: "Failed", signature: null, code: -1005, error: "expired" });
  assert.deepEqual(await running, expected);
  assert.deepEqual(await executeOrder(input, deps), expected);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
});

test("a settle pass starts again after the clock steps back", async () => {
  let now = NOW;
  let heightReads = 0;
  const { deps } = fake({
    now: () => now,
    getBlockHeight: async () => {
      heightReads += 1;
      return LAST_VALID;
    },
  });
  await createOrder(buy(), deps);
  now += 120000;
  await settleOrders(deps);
  assert.equal(heightReads, 1);
  now -= 3600000;
  await settleOrders(deps);
  assert.equal(heightReads, 2);
  now += 4999;
  await settleOrders(deps);
  assert.equal(heightReads, 2);
  now += 1;
  await settleOrders(deps);
  assert.equal(heightReads, 3);
});

test("a settle start up to 60 seconds before the last pass start runs no pass and keeps that start, and one further back runs it", async () => {
  let now = NOW;
  let heightReads = 0;
  const { deps } = fake({
    now: () => now,
    getBlockHeight: async () => {
      heightReads += 1;
      return LAST_VALID;
    },
  });
  await createOrder(buy(), deps);
  now += 120000;
  await settleOrders(deps);
  assert.equal(heightReads, 1);
  const lastPass = async () => Number(((await db.query("SELECT last_pass_at FROM swap_settle")).rows[0] as { last_pass_at: unknown }).last_pass_at);
  for (const back of [1, 30000, 60000]) {
    await settleOrders({ ...deps, now: () => now - back });
    assert.equal(heightReads, 1, `${back} ms back`);
    assert.equal(await lastPass(), now);
  }
  await settleOrders({ ...deps, now: () => now - 60001 });
  assert.equal(heightReads, 2);
  assert.equal(await lastPass(), now - 60001);
});

test("after one send to Jupiter, a failed or processed lookup never sends the order again, and not found does", async () => {
  let lookup: Lookup = async () => null;
  let sent = 0;
  const { deps } = fake({
    getSignatureStatus: (signature) => lookup(signature),
    execute: async () => {
      sent += 1;
      if (sent === 1) throw new AppError("UPSTREAM_ERROR", "timeout");
      return SUCCESS;
    },
  });
  const { requestId, signed, signature } = await ordered(deps);
  const input = { requestId, signedTransaction: signed };
  await assert.rejects(executeOrder(input, deps), UNKNOWN);
  assert.equal(sent, 1);
  const unknown: Lookup[] = [
    async () => {
      throw new AppError("UPSTREAM_ERROR", "rpc down");
    },
    async () => ({ landed: false, err: null }),
  ];
  for (const next of unknown) {
    lookup = next;
    await assert.rejects(executeOrder(input, deps), UNKNOWN);
  }
  assert.equal(sent, 1);
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
  lookup = async () => null;
  assert.deepEqual(await executeOrder(input, deps), success(requestId, signature));
  assert.equal(sent, 2);
});

function blockhashOf(transaction: string): string {
  return VersionedTransaction.deserialize(Buffer.from(transaction, "base64")).message.recentBlockhash;
}

test("executeOrder calls an order dead only when its blockhash expired too, and checks it before the last lookup", async () => {
  let now = NOW;
  let check: Check = async () => true;
  const events: string[] = [];
  const { deps, calls } = fake({
    now: () => now,
    dailyCap: 1,
    globalDailyCap: 1,
    getBlockHeight: async () => {
      events.push("height");
      return LAST_VALID + 1;
    },
    getSignatureStatus: async () => {
      events.push("status");
      return null;
    },
    isBlockhashValid: (blockhash) => {
      events.push(`blockhash ${blockhash}`);
      return check(blockhash);
    },
  });
  const a = await ordered(deps);
  const input = { requestId: a.requestId, signedTransaction: a.signed };
  now += 90000;
  const unknown: Check[] = [
    async () => true,
    async () => {
      throw new AppError("UPSTREAM_ERROR", "rpc down");
    },
  ];
  for (const next of unknown) {
    check = next;
    await assert.rejects(executeOrder(input, deps), UNKNOWN);
    assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
  }
  await assert.rejects(createOrder(buy("5", newWallet()), deps), { code: "SPONSOR_LIMIT" });
  check = async () => false;
  events.length = 0;
  await assert.rejects(executeOrder(input, deps), { code: "ORDER_EXPIRED" });
  assert.deepEqual(events, ["status", "height", `blockhash ${blockhashOf(a.transaction)}`, "status"]);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  assert.equal(calls.execute.length, 0);
});

test("settling never refunds an order whose blockhash is still valid or whose blockhash check fails", async () => {
  let now = NOW;
  let check: Check = async () => true;
  const checked: string[] = [];
  const { deps, calls } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => LAST_VALID + 1,
    isBlockhashValid: (blockhash) => {
      checked.push(blockhash);
      return check(blockhash);
    },
  });
  const a = await createOrder(buy(), deps);
  now += 120000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 1 });
  check = async () => {
    throw new AppError("UPSTREAM_ERROR", "rpc down");
  };
  now += 5000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 1 });
  assert.equal(calls.status.length, 0);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
  check = async () => false;
  now += 5000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  assert.equal(calls.status.length, 1);
  assert.deepEqual(checked, Array(3).fill(blockhashOf(a.transaction)));
});

const SLOT_CASES: [number | null, number | null][] = [
  [100, 99],
  [null, 100],
  [100, null],
];

test("executeOrder calls an order dead only when the last lookup comes from a node at or past the expired check's slot", async () => {
  let now = NOW;
  let checkSlot: number | null = null;
  let lookupSlot: number | null = null;
  const { deps, calls } = fake({ now: () => now, globalDailyCap: 1, getBlockHeight: async () => LAST_VALID + 1 });
  deps.isBlockhashValid = async () => ({ value: false, slot: checkSlot });
  deps.getSignatureStatus = async () => ({ value: null, slot: lookupSlot });
  const { requestId, signed } = await ordered(deps);
  const input = { requestId, signedTransaction: signed };
  now += 90000;
  for (const [check, found] of SLOT_CASES) {
    [checkSlot, lookupSlot] = [check, found];
    await assert.rejects(executeOrder(input, deps), UNKNOWN, `check ${check}, lookup ${found}`);
    assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
    await assert.rejects(createOrder(buy(), deps), PENDING);
    await assert.rejects(createOrder(buy("5", newWallet()), deps), { code: "SPONSOR_LIMIT" });
  }
  [checkSlot, lookupSlot] = [100, 100];
  await assert.rejects(executeOrder(input, deps), { code: "ORDER_EXPIRED" });
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  assert.equal(calls.execute.length, 0);
});

test("a settle pass refunds an order only when the lookup comes from a node at or past the expired check's slot", async () => {
  let now = NOW;
  let checkSlot: number | null = null;
  let lookupSlot: number | null = null;
  const { deps } = fake({ now: () => now, dailyCap: 1, getBlockHeight: async () => LAST_VALID + 1 });
  deps.isBlockhashValid = async () => ({ value: false, slot: checkSlot });
  deps.getSignatureStatus = async () => ({ value: null, slot: lookupSlot });
  await createOrder(buy(), deps);
  now += 120000;
  for (const [check, found] of SLOT_CASES) {
    [checkSlot, lookupSlot] = [check, found];
    await settleOrders(deps);
    assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 1 }, `check ${check}, lookup ${found}`);
    now += 5000;
  }
  [checkSlot, lookupSlot] = [100, 100];
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
});

test("executeOrder counts a false blockhash check as unknown until 90 seconds after signing", async () => {
  let now = NOW;
  const { deps, calls } = fake({
    now: () => now,
    globalDailyCap: 1,
    getOrder: async (p) => ({ ...orderFor(p), lastValidBlockHeight: 0 }),
    getBlockHeight: async () => LAST_VALID - 140,
  });
  const { requestId, signed } = await ordered(deps);
  const input = { requestId, signedTransaction: signed };
  for (const age of [0, 89999]) {
    now = NOW + age;
    await assert.rejects(executeOrder(input, deps), UNKNOWN, `age ${age}`);
    assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 0 });
    await assert.rejects(createOrder(buy(), deps), PENDING);
    await assert.rejects(createOrder(buy("5", newWallet()), deps), { code: "SPONSOR_LIMIT" });
  }
  assert.equal(calls.blockhash.length, 0);
  now = NOW + 90000;
  await assert.rejects(executeOrder(input, deps), { code: "ORDER_EXPIRED" });
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  await assert.rejects(executeOrder(input, deps), { code: "ORDER_EXPIRED" });
  assert.equal(calls.execute.length, 0);
  await createOrder(buy(), deps);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
});

test("a settle pass keeps an order younger than 90 seconds in the list on a false blockhash check", async () => {
  let now = NOW;
  let height = LAST_VALID;
  const { deps, calls } = fake({ now: () => now, dailyCap: 1, getBlockHeight: async () => height });
  await createOrder(buy(), deps);
  now += 150000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 1 });
  height = LAST_VALID + 1;
  now = NOW + 85000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 1 });
  assert.equal(calls.status.length, 0);
  await assert.rejects(createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
  now = NOW + 90000;
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  assert.equal(calls.status.length, 1);
});

/**
 * A second instance of the swap module on the same database, as a second API replica or a restarted process: it has
 * its own process state (the runs in flight, the settle pass of the process and the process start) and shares every
 * table. Each name gives a new instance.
 */
async function replica(name: string): Promise<typeof import("./swap.ts")> {
  return import(`./swap.ts?replica=${name}`);
}

/**
 * A run that two replicas send twice waits for an answer that never comes, so these tests end with a timeout failure
 * instead of a wait without end.
 */
const REPLICA_TEST = { timeout: 20000 };

/**
 * Waits one event loop turn at a time, 100 turns at most, until `done` holds.
 */
async function until(done: () => boolean): Promise<void> {
  for (let turn = 0; turn < 100 && !done(); turn++) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(done());
}

test("two replicas that execute one order send it to Jupiter once, and the replica without the claim answers OUTCOME_UNKNOWN", REPLICA_TEST, async () => {
  const other = await replica("double-execute");
  const sent: string[] = [];
  let release: (result: ExecuteResult) => void = () => {};
  const { deps } = fake({
    execute: (p) => {
      sent.push(p.requestId);
      return new Promise<ExecuteResult>((resolve) => {
        release = resolve;
      });
    },
  });
  const a = await ordered(deps);
  const input = { requestId: a.requestId, signedTransaction: a.signed };
  const first = executeOrder(input, deps);
  await until(() => sent.length === 1);
  await assert.rejects(other.executeOrder(input, deps), UNKNOWN);
  release(SUCCESS);
  assert.deepEqual(await first, success(a.requestId, a.signature));
  assert.deepEqual(await other.executeOrder(input, deps), success(a.requestId, a.signature));
  assert.deepEqual(sent, [a.requestId]);
});

test("two replicas racing a double execute of one order send it once", REPLICA_TEST, async () => {
  const other = await replica("double-race");
  const { deps, calls } = fake();
  for (let round = 0; round < 5; round++) {
    const a = await ordered(deps, Keypair.generate());
    const input = { requestId: a.requestId, signedTransaction: a.signed };
    const settled = await Promise.allSettled([executeOrder(input, deps), other.executeOrder(input, deps)]);
    for (const outcome of settled) {
      if (outcome.status === "fulfilled") assert.deepEqual(outcome.value, success(a.requestId, a.signature));
      else assert.equal(outcome.reason.code, UNKNOWN.code);
    }
    assert.ok(settled.some((outcome) => outcome.status === "fulfilled"));
    assert.equal(calls.execute.length, round + 1);
  }
});

test("the open-order limit holds across two replicas that place orders of one wallet at the same time", REPLICA_TEST, async () => {
  const other = await replica("open-limit");
  const { deps, calls } = fake({ maxOpenOrders: 2 });
  const settled = await Promise.allSettled([createOrder(buy(), deps), other.createOrder(buy(), deps), createOrder(buy(), deps), other.createOrder(buy(), deps)]);
  assert.deepEqual(settled.map((s) => (s.status === "fulfilled" ? "ok" : s.reason.message)).sort(), ["ok", "ok", OPEN_LIMIT.message, OPEN_LIMIT.message].sort());
  assert.equal(calls.getOrder.length, 2);
  assert.deepEqual(await state(), { caps: 2, pending: 2, results: 0, settling: 0 });
});

test("the next order of a wallet clears the placing rows that a stopped process left 2 minutes ago and gives their counts back on their day", REPLICA_TEST, async () => {
  let now = Date.UTC(2026, 11, 11, 23, 59);
  const limits = { now: () => now, dailyCap: 2, maxOpenOrders: 2 };
  const { deps } = fake(limits);
  let asked = 0;
  const hung = fake({ ...limits, getOrder: () => ((asked += 1), new Promise<Order>(() => {})) });
  const stopped = await replica("stopped-placing");
  const counts = async () => (await db.query("SELECT day::text AS day, count FROM daily_counts ORDER BY day, key")).rows;
  void stopped.createOrder(buy(), hung.deps);
  void stopped.createOrder(buy(), hung.deps);
  await until(() => asked === 2);
  assert.deepEqual(await counts(), [{ day: "2026-12-11", count: 2 }, { day: "2026-12-11", count: 2 }]);
  now += 119999;
  await assert.rejects(createOrder(buy(), deps), OPEN_LIMIT);
  now += 1;
  await createOrder(buy(), deps);
  assert.deepEqual(await counts(), [{ day: "2026-12-12", count: 1 }, { day: "2026-12-12", count: 1 }]);
  assert.deepEqual((await db.query("SELECT phase FROM swap_orders")).rows, [{ phase: "pending" }]);
});

test("a restart keeps the open orders and their cap slots, and the settle pass of the new process decides them from the chain", REPLICA_TEST, async () => {
  let now = NOW;
  const landed = new Set<string>();
  const { deps, calls } = fake({
    now: () => now,
    dailyCap: 1,
    getBlockHeight: async () => LAST_VALID + 1,
    getSignatureStatus: async (signature) => (landed.has(signature) ? { landed: true, err: null } : null),
  });
  const other = Keypair.generate();
  const a = await ordered(deps);
  const b = await ordered(deps, other);
  const restarted = await replica("restart");
  await assert.rejects(restarted.createOrder(buy(), deps), { code: "SPONSOR_LIMIT" });
  assert.deepEqual(await state(), { caps: 3, pending: 2, results: 0, settling: 0 });
  landed.add(b.signature);
  now += 120000;
  await restarted.settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 2, settling: 0 });
  await assert.rejects(restarted.executeOrder({ requestId: a.requestId, signedTransaction: a.signed }, deps), { code: "ORDER_EXPIRED" });
  assert.deepEqual(await restarted.executeOrder({ requestId: b.requestId, signedTransaction: b.signed }, deps), success(b.requestId, b.signature));
  await restarted.createOrder(buy(), deps);
  await assert.rejects(restarted.createOrder(buy("5", other.publicKey.toBase58()), deps), { code: "SPONSOR_LIMIT" });
  assert.equal(calls.execute.length, 0);
});

test("a crash between the claim and the send leaves an order that blocks its wallet until the settle pass of a new process decides it", REPLICA_TEST, async () => {
  let now = NOW;
  let readHeight: () => Promise<number> = () => new Promise<number>(() => {});
  const { deps, calls } = fake({ now: () => now, dailyCap: 1, getBlockHeight: () => readHeight() });
  const crashed = await replica("crashed");
  const a = await crashed.createOrder(buy(), deps);
  const input = { requestId: a.requestId, signedTransaction: userSigned(a.transaction) };
  void crashed.executeOrder(input, deps);
  await until(() => calls.status.length === 1);
  const restarted = await replica("after-crash");
  readHeight = async () => LAST_VALID + 1;
  await assert.rejects(restarted.executeOrder(input, deps), UNKNOWN);
  await assert.rejects(restarted.createOrder(buy(), deps), PENDING);
  assert.equal(calls.status.length, 1);
  now += 120000;
  await restarted.settleOrders(deps);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  await assert.rejects(restarted.executeOrder(input, deps), { code: "ORDER_EXPIRED" });
  await restarted.createOrder(buy(), deps);
  assert.equal(calls.execute.length, 0);
});

test("the claim of a process that stopped ends with its lease after 3 minutes, and then another replica runs the order", REPLICA_TEST, async () => {
  let now = NOW;
  let readHeight: () => Promise<number> = () => new Promise<number>(() => {});
  const { deps, calls } = fake({ now: () => now, getBlockHeight: () => readHeight() });
  const stopped = await replica("stopped");
  const a = await stopped.createOrder(buy(), deps);
  const input = { requestId: a.requestId, signedTransaction: userSigned(a.transaction) };
  void stopped.executeOrder(input, deps);
  await until(() => calls.status.length === 1);
  const other = await replica("after-stop");
  readHeight = async () => LAST_VALID - 10;
  now += 179999;
  await assert.rejects(other.executeOrder(input, deps), UNKNOWN);
  assert.equal(calls.execute.length, 0);
  now += 1;
  assert.deepEqual(await other.executeOrder(input, deps), success(a.requestId, a.signature));
  assert.equal(calls.execute.length, 1);
});

test("a run that lost its claim to another replica before its send never calls Jupiter", REPLICA_TEST, async () => {
  let now = NOW;
  const heights: ((height: number) => void)[] = [];
  const { deps, calls } = fake({ now: () => now, getBlockHeight: () => new Promise<number>((resolve) => heights.push(resolve)) });
  const other = await replica("claim-taken");
  const a = await createOrder(buy(), deps);
  const input = { requestId: a.requestId, signedTransaction: userSigned(a.transaction) };
  const slow = executeOrder(input, deps);
  await until(() => heights.length === 1);
  now += 180000;
  const taken = other.executeOrder(input, deps);
  await until(() => heights.length === 2);
  heights[0](LAST_VALID - 10);
  await assert.rejects(slow, UNKNOWN);
  assert.equal(calls.execute.length, 0);
  heights[1](LAST_VALID - 10);
  assert.deepEqual(await taken, success(a.requestId, a.signature));
  assert.equal(calls.execute.length, 1);
});

test("a run that lost its claim while Jupiter answered changes neither the order nor its counts, and the send starts the lease again", REPLICA_TEST, async () => {
  let now = NOW;
  const sends: ((result: ExecuteResult) => void)[] = [];
  const { deps } = fake({ now: () => now, execute: () => new Promise<ExecuteResult>((resolve) => sends.push(resolve)) });
  const other = await replica("claim-taken-after-send");
  const a = await createOrder(buy(), deps);
  const input = { requestId: a.requestId, signedTransaction: userSigned(a.transaction) };
  const row = async () => (await db.query("SELECT phase, counts, claim, result FROM swap_orders")).rows[0];
  const slowDeps = { ...deps, getBlockHeight: async () => ((now += 60000), LAST_VALID - 10) };
  const slow = executeOrder(input, slowDeps);
  await until(() => sends.length === 1);
  now = NOW + 239999;
  await assert.rejects(other.executeOrder(input, deps), UNKNOWN);
  now = NOW + 240000;
  const taken = other.executeOrder(input, deps);
  await until(() => sends.length === 2);
  const held = await row();
  sends[0](SUCCESS);
  await assert.rejects(slow, UNKNOWN);
  assert.deepEqual(await row(), held);
  sends[1](SUCCESS);
  assert.deepEqual(await taken, success(a.requestId, a.signature));
  assert.equal(await capKeys(), 2);
});

test("a run whose order a settle pass closed before the send never calls Jupiter", REPLICA_TEST, async () => {
  let now = NOW;
  const heights: ((height: number) => void)[] = [];
  const { deps, calls } = fake({ now: () => now, getBlockHeight: () => new Promise<number>((resolve) => heights.push(resolve)) });
  const a = await createOrder(buy(), deps);
  const running = executeOrder({ requestId: a.requestId, signedTransaction: userSigned(a.transaction) }, deps);
  await until(() => heights.length === 1);
  now += 120000;
  await settleOrders({ ...deps, getBlockHeight: async () => LAST_VALID + 1 });
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
  heights[0](LAST_VALID - 10);
  await assert.rejects(running, UNKNOWN);
  assert.equal(calls.execute.length, 0);
});

test("releaseHolds ends the claims and the settle hold of a process, so another replica takes its orders at once", REPLICA_TEST, async () => {
  let now = NOW;
  const heights: ((height: number) => void)[] = [];
  const checks: ((valid: boolean) => void)[] = [];
  const { deps, calls } = fake({ now: () => now });
  const other = await replica("after-release");
  const settling = await ordered(deps, Keypair.generate());
  now += 120000;
  const stopping = { ...deps, getBlockHeight: async () => LAST_VALID + 1, isBlockhashValid: () => new Promise<{ value: boolean; slot: number }>((resolve) => checks.push((value) => resolve({ value, slot: SLOT }))) };
  const pass = settleOrders(stopping);
  await until(() => checks.length === 1);
  const a = await ordered(stopping);
  const input = { requestId: a.requestId, signedTransaction: a.signed };
  const running = executeOrder(input, { ...deps, getBlockHeight: () => new Promise<number>((resolve) => heights.push(resolve)) });
  await until(() => heights.length === 1);
  await assert.rejects(other.executeOrder(input, deps), UNKNOWN);
  await releaseHolds();
  assert.deepEqual((await db.query("SELECT 1 FROM swap_orders WHERE claim IS NOT NULL OR claimed_until IS NOT NULL OR settle_claim IS NOT NULL OR settle_until IS NOT NULL")).rows, []);
  assert.deepEqual(await other.executeOrder(input, deps), success(a.requestId, a.signature));
  now += 5000;
  await other.settleOrders({ ...deps, getBlockHeight: async () => LAST_VALID + 1 });
  await assert.rejects(other.executeOrder({ requestId: settling.requestId, signedTransaction: settling.signed }, deps), { code: "ORDER_EXPIRED" });
  heights[0](LAST_VALID - 10);
  await assert.rejects(running, UNKNOWN);
  assert.equal(calls.execute.length, 1);
  checks[0](true);
  await pass;
  await releaseHolds();
});

test("a settle pass begins no order 90 seconds or more after its start, and the next pass takes the rest", async () => {
  let now = NOW;
  const { deps, calls } = fake({
    now: () => now,
    getBlockHeight: async () => LAST_VALID + 1,
    isBlockhashValid: async () => {
      now += 45000;
      return false;
    },
  });
  for (let i = 0; i < 3; i++) await createOrder(buy("5", newWallet()), deps);
  now += 120000;
  await settleOrders(deps);
  assert.equal(calls.status.length, 2);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 2, settling: 1 });
  assert.deepEqual((await db.query("SELECT 1 FROM swap_orders WHERE settle_until IS NOT NULL OR settle_claim IS NOT NULL")).rows, []);
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 3, settling: 0 });
});

test("a settle pass that outlived its lease never releases the order that a later pass of another replica holds", REPLICA_TEST, async () => {
  let now = NOW;
  const checks: ((valid: boolean) => void)[] = [];
  const { deps } = fake({
    now: () => now,
    getBlockHeight: async () => LAST_VALID + 1,
    isBlockhashValid: () => new Promise<boolean>((resolve) => checks.push(resolve)),
  });
  const later = await replica("settle-later");
  const third = await replica("settle-third");
  await createOrder(buy(), deps);
  const holder = async () => (await db.query("SELECT settle_claim, settle_until::float8 AS until FROM swap_orders")).rows[0];
  now += 120000;
  const slow = settleOrders(deps);
  await until(() => checks.length === 1);
  now += 120000;
  const pass = later.settleOrders(deps);
  await until(() => checks.length === 2);
  const held = await holder();
  checks[0](true);
  await slow;
  assert.deepEqual(await holder(), held);
  now += 5000;
  await third.settleOrders(deps);
  assert.equal(checks.length, 2);
  checks[1](false);
  await pass;
  assert.deepEqual(await holder(), { settle_claim: null, until: null });
  assert.deepEqual(await state(), { caps: 0, pending: 0, results: 1, settling: 0 });
});

test("a swap call answers while the first cleanup statement of its settle pass still runs", REPLICA_TEST, async () => {
  let now = NOW;
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let cleanups = 0;
  const slow: Db = {
    query: async (text, params) => {
      if (text.startsWith("WITH moved")) {
        cleanups += 1;
        await held;
      }
      return db.query(text, params);
    },
    transaction: (run) => db.transaction(run),
  };
  const { deps } = fake({ now: () => now, db: slow });
  await createOrder(buy(), deps);
  now += 120000;
  await createOrder(buy(), deps);
  await until(() => cleanups === 1);
  assert.deepEqual(await state(), { caps: 2, pending: 2, results: 0, settling: 0 });
  release();
  await settleOrders(deps);
  assert.deepEqual(await state(), { caps: 2, pending: 1, results: 0, settling: 1 });
});

test("a settle pass gives back the 20 oldest placing rows at most, and the next pass the rest", async () => {
  let now = NOW;
  const { deps } = fake({ now: () => now });
  for (let i = 0; i < 25; i++) await openPlacing(db, `W${i}`, NOW + i, { dailyCap: 10, globalDailyCap: 200, maxOpenOrders: 2 });
  const left = async () => ((await db.query("SELECT request_id, wallet FROM swap_orders ORDER BY created_at")).rows as { wallet: string }[]).map((row) => row.wallet);
  now += 121000;
  await settleOrders(deps);
  assert.deepEqual(await left(), ["W20", "W21", "W22", "W23", "W24"]);
  assert.equal(await capKeys(), 6);
  now += 5000;
  await settleOrders(deps);
  assert.deepEqual(await left(), []);
  assert.equal(await capKeys(), 0);
});

test("a settle pass stops at the first placing row that the database fails to give back", async () => {
  let now = NOW;
  let down = false;
  let transactions = 0;
  let heightReads = 0;
  const failing: Db = {
    query: (text, params) => db.query(text, params),
    transaction: async (run) => {
      if (!down) return db.transaction(run);
      transactions += 1;
      throw Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    },
  };
  const { deps } = fake({ now: () => now, db: failing, getBlockHeight: async () => ((heightReads += 1), LAST_VALID) });
  await createOrder(buy(), deps);
  down = true;
  for (let i = 0; i < 3; i++) await openPlacing(db, `W${i}`, NOW, { dailyCap: 10, globalDailyCap: 200, maxOpenOrders: 2 });
  now += 120000;
  await settleOrders(deps);
  assert.equal(transactions, 1);
  assert.equal(heightReads, 0);
  assert.deepEqual(logged(), ["swap: give back failed (ECONNREFUSED)"]);
});

test("a swap call that allows no settle pass runs one statement on swap_settle and changes no order row", async () => {
  let now = NOW;
  const statements: string[] = [];
  const recording: Db = {
    query: (text, params) => {
      statements.push(text.split(" ").slice(0, 2).join(" "));
      return db.query(text, params);
    },
    transaction: (run) => db.transaction(run),
  };
  const { deps } = fake({ now: () => now, db: recording });
  const done = await ordered(deps);
  await executeOrder({ requestId: done.requestId, signedTransaction: done.signed }, deps);
  await settleOrders(deps);
  now += 4000;
  statements.length = 0;
  await assert.rejects(executeOrder({ requestId: randomUUID(), signedTransaction: "AAAA" }, deps), { code: "ORDER_NOT_FOUND" });
  assert.deepEqual(statements, ["SELECT *", "UPDATE swap_settle"]);
  now = NOW + 600000;
  statements.length = 0;
  await assert.rejects(executeOrder({ requestId: randomUUID(), signedTransaction: "AAAA" }, deps), { code: "ORDER_NOT_FOUND" });
  await settleOrders(deps);
  assert.deepEqual(statements.slice(0, 5), ["SELECT *", "UPDATE swap_settle", "WITH moved", "DELETE FROM", "SELECT request_id"]);
  assert.deepEqual(await state(), { caps: 2, pending: 0, results: 0, settling: 0 });
});

test("a settle pass deletes the rows of swap orders 7 days after they were made, at most 1000 rows per pass", async () => {
  let now = NOW;
  const { deps } = fake({ now: () => now });
  await db.query(
    "INSERT INTO swap_orders (request_id, wallet, phase, created_at, cap_day, cap_keys, counts) " +
      "SELECT 'old-' || n, 'w', 'closed', $1::bigint + n, '2026-12-11', '{}', 'kept' FROM generate_series(0, 1000) AS n",
    [NOW],
  );
  const rows = async () => ((await db.query("SELECT count(*)::int AS n FROM swap_orders")).rows[0] as { n: number }).n;
  now = NOW + 7 * DAY_MS - 1;
  await settleOrders(deps);
  assert.equal(await rows(), 1001);
  now = NOW + 7 * DAY_MS + 1000;
  await settleOrders(deps);
  assert.equal(await rows(), 1);
  now += 5000;
  await settleOrders(deps);
  assert.equal(await rows(), 0);
});

const RPC_URL = "https://rpc.example.test/";

async function withEnv(values: Record<string, string | undefined>, run: () => Promise<void>): Promise<void> {
  const saved = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  const apply = (entries: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(entries)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  apply(values);
  try {
    await run();
  } finally {
    apply(saved);
  }
}

test("realSwapDeps reads the block height and checks the blockhash at finalized commitment", async () => {
  const bodies: { method: string }[] = [];
  const urls: string[] = [];
  let height: unknown = 123;
  const fetchMock = mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    urls.push(String(url));
    bodies.push(body);
    const result = body.method === "getBlockHeight" ? height : { context: { slot: 1 }, value: false };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
  });
  try {
    await withEnv({ FEE_PAYER_SECRET_KEY: bs58.encode(Keypair.generate().secretKey), SOLANA_RPC_URL: RPC_URL }, async () => {
      const deps = realSwapDeps();
      assert.equal(await deps.getBlockHeight(), 123);
      assert.deepEqual(await deps.isBlockhashValid("11111111111111111111111111111111"), { value: false, slot: 1 });
      assert.deepEqual(bodies, [
        { jsonrpc: "2.0", id: 1, method: "getBlockHeight", params: [{ commitment: "finalized" }] },
        { jsonrpc: "2.0", id: 1, method: "isBlockhashValid", params: ["11111111111111111111111111111111", { commitment: "finalized" }] },
      ]);
      assert.deepEqual(urls, [RPC_URL, RPC_URL]);
      height = 1.5;
      await assert.rejects(deps.getBlockHeight(), { code: "UPSTREAM_ERROR" });
    });
  } finally {
    fetchMock.mock.restore();
  }
});

test("realSwapDeps caps a wallet at 10 orders, all wallets at 200 by default, a wallet at 2 open orders, and a fee payer loss at 5000000 lamports", async () => {
  const key = Keypair.generate();
  let loss = 0;
  const fetchMock = mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const value = body.method === "getBalance" ? 10000000 : { err: null, accounts: [{ lamports: 10000000 - loss }] };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 1 }, value } }));
  });
  const env = {
    FEE_PAYER_SECRET_KEY: bs58.encode(key.secretKey),
    SOLANA_RPC_URL: RPC_URL,
    SPONSOR_GLOBAL_DAILY_CAP: undefined,
    FEE_PAYER_MAX_LOSS_LAMPORTS: undefined,
  };
  try {
    await withEnv(env, async () => {
      const deps = realSwapDeps();
      assert.deepEqual([deps.dailyCap, deps.globalDailyCap, deps.maxOpenOrders], [10, 200, 2]);
      assert.ok(deps.startedAt <= Date.now());
      await new Promise((resolve) => setTimeout(resolve, 5));
      assert.equal(realSwapDeps().startedAt, deps.startedAt);
      const message = new TransactionMessage({ payerKey: key.publicKey, recentBlockhash: PublicKey.default.toBase58(), instructions: [] });
      const tx = new VersionedTransaction(message.compileToV0Message());
      loss = 5000001;
      assert.equal((await deps.checkLoss(tx)).ok, false);
      loss = 5000000;
      assert.deepEqual(await deps.checkLoss(tx), { ok: true });
    });
    assert.equal(fetchMock.mock.callCount(), 4);
  } finally {
    fetchMock.mock.restore();
  }
});

function routeCall(path: string, ip: string, body: string, headers: Record<string, string> = {}): Request {
  return new Request(`http://localhost/api/swap/${path}`, { method: "POST", headers: { "x-forwarded-for": ip, ...headers }, body });
}

async function errorOf(response: Response): Promise<[number, string]> {
  const body = await response.json();
  return [response.status, body.error.code];
}

test("the order route allows 20 calls an hour per address and refuses a cross-site call and a malformed body", async () => {
  clearRateLimits();
  for (let i = 0; i < 20; i++) assert.deepEqual(await errorOf(await orderRoute(routeCall("order", "203.0.113.1", "{}"))), [400, "INVALID_INPUT"]);
  assert.deepEqual(await errorOf(await orderRoute(routeCall("order", "203.0.113.1", "{}"))), [429, "RATE_LIMITED"]);
  const crossSite = routeCall("order", "203.0.113.2", "{}", { "sec-fetch-site": "cross-site" });
  assert.deepEqual(await errorOf(await orderRoute(crossSite)), [403, "FORBIDDEN"]);
  assert.deepEqual(await errorOf(await orderRoute(routeCall("order", "203.0.113.3", "not json"))), [400, "INVALID_INPUT"]);
});

test("the swap routes map an AppError to its status and code", async () => {
  clearRateLimits();
  const fetchMock = mock.method(globalThis, "fetch", async () => {
    throw new Error("no network in this test");
  });
  const order = JSON.stringify({ wallet: "abc", side: "buy", mint: MINT, amount: "5" });
  const execute = JSON.stringify({ requestId: randomUUID(), signedTransaction: "AAAA" });
  const key = bs58.encode(Keypair.generate().secretKey);
  try {
    await withEnv({ FEE_PAYER_SECRET_KEY: key, SOLANA_RPC_URL: undefined }, async () => {
      assert.deepEqual(await errorOf(await orderRoute(routeCall("order", "203.0.113.4", order))), [500, "CONFIG_MISSING"]);
      assert.deepEqual(await errorOf(await executeRoute(routeCall("execute", "203.0.113.4", execute))), [500, "CONFIG_MISSING"]);
    });
    await withEnv({ FEE_PAYER_SECRET_KEY: key, SOLANA_RPC_URL: RPC_URL }, async () => {
      assert.deepEqual(await errorOf(await orderRoute(routeCall("order", "203.0.113.4", order))), [400, "INVALID_INPUT"]);
      assert.deepEqual(await errorOf(await executeRoute(routeCall("execute", "203.0.113.4", execute))), [500, "CONFIG_MISSING"]);
    });
    assert.equal(fetchMock.mock.callCount(), 0);
  } finally {
    fetchMock.mock.restore();
  }
});

test("the execute route refuses a cross-site call and a malformed body", async () => {
  clearRateLimits();
  const crossSite = routeCall("execute", "203.0.113.5", "{}", { "sec-fetch-site": "cross-site" });
  assert.deepEqual(await errorOf(await executeRoute(crossSite)), [403, "FORBIDDEN"]);
  assert.deepEqual(await errorOf(await executeRoute(routeCall("execute", "203.0.113.5", "not json"))), [400, "INVALID_INPUT"]);
  assert.deepEqual(await errorOf(await executeRoute(routeCall("execute", "203.0.113.5", "{}"))), [400, "INVALID_INPUT"]);
});

test("realSwapDeps answers CONFIG_MISSING without DATABASE_URL in production, so the caps never fall back to process memory", async () => {
  await withEnv({ FEE_PAYER_SECRET_KEY: bs58.encode(Keypair.generate().secretKey), SOLANA_RPC_URL: RPC_URL, DATABASE_URL: undefined, NODE_ENV: "production" }, async () => {
    assert.throws(() => realSwapDeps(), { code: "CONFIG_MISSING", message: "Missing environment variable DATABASE_URL" });
  });
});

test("realSwapDeps answers CONFIG_MISSING without SOLANA_RPC_URL, so the swap routes never use the public endpoint", async () => {
  await withEnv({ FEE_PAYER_SECRET_KEY: bs58.encode(Keypair.generate().secretKey), SOLANA_RPC_URL: undefined }, async () => {
    assert.throws(() => realSwapDeps(), { code: "CONFIG_MISSING", message: "Missing environment variable SOLANA_RPC_URL" });
  });
  await withEnv({ FEE_PAYER_SECRET_KEY: bs58.encode(Keypair.generate().secretKey), SOLANA_RPC_URL: "" }, async () => {
    assert.throws(() => realSwapDeps(), { code: "CONFIG_MISSING" });
  });
});
