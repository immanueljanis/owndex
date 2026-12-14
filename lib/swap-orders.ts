import { randomUUID } from "node:crypto";
import { addIn, giveBackIn, takeIn, utcDay } from "./counts.ts";
import { failureCode, schemaOnce, type Db, type Sql } from "./db.ts";
import { AppError } from "./http.ts";
import type { ExecuteResult } from "./jupiter.ts";

/**
 * `signature` is always the fee payer signature of the order, which is also the transaction id.
 */
export type SwapResult = { status: ExecuteResult["status"]; signature: string; code: number | null; error: string | null; requestId: string };

/**
 * A stored answer: the final result of a landed swap, or the marker of a dead order.
 */
export type Answer = SwapResult | "expired";

/**
 * One signed order, as the table `swap_orders` holds it.
 * `phase`: `pending` for 2 minutes after the fee payer signature, then `settling` (the settle list, which a settle pass
 * reads), then `closed` once the order landed, was found dead or left the settle list. `settleSince` is the time it
 * entered the settle list. `capDay` and `capKeys` name the day counts that its cap take took; `counts` is `held` until
 * the order is decided, `kept` once it landed and `refunded` once it was found dead. `started` is true from the first
 * execute claim, `sent` once a run called Jupiter's execute for it, `jupiterFailed` once Jupiter answered Failed.
 * `answer` is the stored answer while it lives (10 minutes), else null.
 */
export type SwapOrder = {
  requestId: string;
  wallet: string;
  phase: "pending" | "settling" | "closed";
  message: string;
  payerSignature: string;
  blockhash: string;
  lastValidBlockHeight: number;
  signedAt: number;
  settleSince: number | null;
  capDay: string;
  capKeys: string[];
  counts: "held" | "kept" | "refunded";
  started: boolean;
  sent: boolean;
  jupiterFailed: boolean;
  answer: Answer | null;
};

/**
 * The row of an order that is being placed, which holds the cap counts of the order until the order is stored. Its id
 * is `placing:<uuid>`, which no Jupiter request id can match.
 */
export type Placing = { id: string };

export const PENDING_TTL_MS = 120000;
export const RESULT_TTL_MS = 600000;
export const SETTLING_MAX = 1000;
export const SETTLE_BATCH = 20;
export const SETTLE_GIVE_UP_MS = 600000;
export const SETTLE_INTERVAL_MS = 5000;
export const RECOVERED_MAX = 1000;

/**
 * How long an execute claim stays live. It is longer than the longest run: two lookups, a block height read and a
 * blockhash check of 8 seconds each, the Jupiter execute call of 40 seconds, and the database steps between them
 * (5 seconds for a connection and 5 for each statement). A claim of a process that stopped ends after it.
 */
export const CLAIM_LEASE_MS = 180000;

/**
 * How long a settle pass keeps the orders it took, so the pass of another replica takes other orders. A pass gives
 * them back when it ends; the lease only ends the hold of a pass that stopped.
 */
export const SETTLE_LEASE_MS = 120000;

/**
 * The age at which a row of an order that is still being placed counts as left by a stopped process: a settle pass
 * deletes it and gives its cap counts back. A placement (mint check, Jupiter order, two guards) ends well before it.
 */
export const PLACING_TTL_MS = 120000;

const WALLET_LOCK = "SELECT pg_advisory_xact_lock(1, hashtext($1))";


type Row = {
  request_id: string;
  wallet: string;
  phase: SwapOrder["phase"];
  message: string;
  payer_signature: string;
  blockhash: string;
  last_valid_block_height: unknown;
  signed_at: unknown;
  settle_since: unknown;
  cap_day: string;
  cap_keys: string[];
  counts: SwapOrder["counts"];
  started: boolean;
  sent: boolean;
  jupiter_failed: boolean;
  result: Answer | null;
  result_expires_at: unknown;
};

const schemas = new WeakMap<Db, ReturnType<typeof schemaOnce>>();

/**
 * The order of a row. A `bigint` column reads as a string from pg, so each one goes through `Number`.
 */
function orderOf(row: Row, now: number): SwapOrder {
  const expiresAt = row.result_expires_at === null ? null : Number(row.result_expires_at);
  return {
    requestId: row.request_id,
    wallet: row.wallet,
    phase: row.phase,
    message: row.message,
    payerSignature: row.payer_signature,
    blockhash: row.blockhash,
    lastValidBlockHeight: Number(row.last_valid_block_height),
    signedAt: Number(row.signed_at),
    settleSince: row.settle_since === null ? null : Number(row.settle_since),
    capDay: row.cap_day,
    capKeys: row.cap_keys,
    counts: row.counts,
    started: row.started,
    sent: row.sent,
    jupiterFailed: row.jupiter_failed,
    answer: expiresAt !== null && expiresAt > now ? row.result : null,
  };
}

/**
 * Runs one database step of the swap state after the schema steps. An AppError passes as it is. Any other failure logs
 * one line with the step and the error code only, and throws BUSY, so no swap step goes on without its state.
 */
async function step<T>(db: Db, name: string, run: () => Promise<T>): Promise<T> {
  let ready = schemas.get(db);
  if (!ready) schemas.set(db, (ready = schemaOnce(db)));
  try {
    await ready();
    return await run();
  } catch (err) {
    if (err instanceof AppError) throw err;
    console.error(`swap: ${name} failed (${failureCode(err)})`);
    throw new AppError("BUSY", "Service is busy, try again later");
  }
}

/**
 * A step that never rejects: a failure was logged by `step`, and the caller goes on.
 */
function quietly(done: Promise<unknown>): Promise<void> {
  return done.then(
    () => undefined,
    () => undefined,
  );
}

/**
 * Reads the order row of `requestId` under a row lock, inside the caller's transaction.
 */
async function locked(tx: Sql, requestId: string, now: number): Promise<SwapOrder | undefined> {
  const [row] = (await tx.query("SELECT * FROM swap_orders WHERE request_id = $1 FOR UPDATE", [requestId])).rows as Row[];
  return row && orderOf(row, now);
}

/**
 * The landed result that a settle pass stored for a `kept` order, "unknown" when that result is gone, or undefined
 * for an order that is not kept.
 */
function settledMeanwhile(order: SwapOrder): SwapResult | "unknown" | undefined {
  if (order.counts !== "kept") return undefined;
  return order.answer && order.answer !== "expired" ? order.answer : "unknown";
}

/**
 * Stores the final result of a landed order for 10 minutes and closes it, inside the caller's transaction. A refunded
 * order takes its cap counts again on its own UTC day, without the limit check, because its slots are spent.
 */
async function finishIn(tx: Sql, order: SwapOrder, value: SwapResult, now: number): Promise<SwapResult> {
  if (order.counts === "refunded") await addIn(tx, order.capDay, order.capKeys);
  await tx.query("UPDATE swap_orders SET counts = 'kept', phase = 'closed', result = $2::jsonb, result_expires_at = $3::bigint WHERE request_id = $1", [
    order.requestId,
    JSON.stringify(value),
    now + RESULT_TTL_MS,
  ]);
  return value;
}

/**
 * Starts the placement of an order of `wallet` in one transaction under the transaction-scoped advisory lock of the
 * wallet, so the checks and the new row are one step for every replica: "swap-pending" when another order of the
 * wallet has a started execute and is open, "open-limit" when the wallet's open orders (being placed, pending or in the
 * settle list) number `maxOpenOrders`, "cap-limit" when the all-or-nothing take of the wallet cap and the global cap of
 * the current UTC day fails. Else it takes both cap counts and inserts the placing row that holds them.
 * Lock order: the wallet lock, then the day counts in sorted key order.
 */
export function openPlacing(
  db: Db,
  wallet: string,
  now: number,
  caps: { dailyCap: number; globalDailyCap: number; maxOpenOrders: number },
): Promise<Placing | "swap-pending" | "open-limit" | "cap-limit"> {
  return step(db, "order", () =>
    db.transaction(async (tx) => {
      await tx.query(WALLET_LOCK, [wallet]);
      const [open] = (
        await tx.query("SELECT count(*)::int AS open, coalesce(bool_or(started), false) AS busy FROM swap_orders WHERE wallet = $1 AND phase <> 'closed'", [wallet])
      ).rows as { open: number; busy: boolean }[];
      if (open.busy) return "swap-pending";
      if (open.open >= caps.maxOpenOrders) return "open-limit";
      const day = utcDay(now);
      const limits: [string, number][] = [
        [`swap:${wallet}`, caps.dailyCap],
        ["swap:all", caps.globalDailyCap],
      ];
      if (!(await takeIn(tx, day, limits))) return "cap-limit";
      const id = `placing:${randomUUID()}`;
      await tx.query("INSERT INTO swap_orders (request_id, wallet, phase, created_at, cap_day, cap_keys, counts) VALUES ($1, $2, 'placing', $3, $4, $5, 'held')", [
        id,
        wallet,
        now,
        day,
        limits.map(([key]) => key),
      ]);
      return { id };
    }),
  );
}

/**
 * Deletes a placing row and gives back its cap counts in one transaction, once: a row that is no longer placing stays.
 * It never rejects; a failure logs one line, and a settle pass deletes the row later.
 */
export function dropPlacing(db: Db, id: string): Promise<void> {
  return quietly(
    step(db, "give back", () =>
      db.transaction(async (tx) => {
        const [row] = (await tx.query("DELETE FROM swap_orders WHERE request_id = $1 AND phase = 'placing' RETURNING cap_day, cap_keys", [id])).rows as Row[];
        if (row) await giveBackIn(tx, row.cap_day, row.cap_keys);
      }),
    ),
  );
}

/**
 * Turns a placing row into a pending order under the request id of Jupiter: "stored", "gone" when the row is no
 * longer placing (a settle pass deleted it and gave its counts back), or "taken" when the request id is already in
 * the table (SQLSTATE 23505), which leaves the placing row as it is.
 */
export function storeOrder(
  db: Db,
  id: string,
  order: { requestId: string; message: string; payerSignature: string; blockhash: string; lastValidBlockHeight: number; signedAt: number },
): Promise<"stored" | "gone" | "taken"> {
  return step(db, "store order", async () => {
    try {
      const { rows } = await db.query(
        "UPDATE swap_orders SET request_id = $2, phase = 'pending', message = $3, payer_signature = $4, blockhash = $5, last_valid_block_height = $6, signed_at = $7 " +
          "WHERE request_id = $1 AND phase = 'placing' RETURNING 1",
        [id, order.requestId, order.message, order.payerSignature, order.blockhash, order.lastValidBlockHeight, order.signedAt],
      );
      return rows.length > 0 ? "stored" : "gone";
    } catch (err) {
      if ((err as { code?: unknown }).code === "23505") return "taken";
      throw err;
    }
  });
}

/**
 * The order of `requestId`, with its answer while that lives, or undefined.
 */
export function readOrder(db: Db, requestId: string, now: number): Promise<SwapOrder | undefined> {
  return step(db, "read", async () => {
    const [row] = (await db.query("SELECT * FROM swap_orders WHERE request_id = $1 AND phase <> 'placing'", [requestId])).rows as Row[];
    return row && orderOf(row, now);
  });
}

/**
 * Claims an open order for one execute run, in one transaction under the advisory lock of its wallet: "swap-pending"
 * when another open order of the wallet has a started execute. Else one conditional UPDATE marks the order started and
 * gives it a claim that lives `CLAIM_LEASE_MS`, only when the order is still open and no live claim holds it, and
 * returns the claimed order with its claim id. "claimed" means a live claim of another run holds it, or the order
 * closed meanwhile; the caller then answers OUTCOME_UNKNOWN and the client asks again.
 */
export function claimOrder(db: Db, order: SwapOrder, now: number): Promise<{ order: SwapOrder; claim: string } | "swap-pending" | "claimed"> {
  return step(db, "claim", () =>
    db.transaction(async (tx) => {
      await tx.query(WALLET_LOCK, [order.wallet]);
      const [other] = (
        await tx.query("SELECT EXISTS (SELECT 1 FROM swap_orders WHERE wallet = $1 AND request_id <> $2 AND started AND phase IN ('pending', 'settling')) AS busy", [
          order.wallet,
          order.requestId,
        ])
      ).rows as { busy: boolean }[];
      if (other.busy) return "swap-pending";
      const claim = randomUUID();
      const [row] = (
        await tx.query(
          "UPDATE swap_orders SET started = true, claim = $2, claimed_until = $3::bigint WHERE request_id = $1 AND phase IN ('pending', 'settling') " +
            "AND (claimed_until IS NULL OR claimed_until <= $4::bigint) RETURNING *",
          [order.requestId, claim, now + CLAIM_LEASE_MS, now],
        )
      ).rows as Row[];
      return row ? { order: orderOf(row, now), claim } : "claimed";
    }),
  );
}

/**
 * Ends the claim of a run that ended. It never rejects; a claim that could not end lives until its lease ends.
 */
export function releaseClaim(db: Db, requestId: string, claim: string): Promise<void> {
  return quietly(step(db, "release", () => db.query("UPDATE swap_orders SET claim = NULL, claimed_until = NULL WHERE request_id = $1 AND claim = $2", [requestId, claim])));
}

/**
 * Records that a run calls Jupiter's execute for the order. The run calls Jupiter only after this resolves.
 */
export async function markSent(db: Db, requestId: string): Promise<void> {
  await step(db, "mark sent", () => db.query("UPDATE swap_orders SET sent = true WHERE request_id = $1", [requestId]));
}

/**
 * Stores the result of a landing read from the chain and closes the order, with the retake of a refunded order, in one
 * transaction (`finishIn`), also when the order was closed meanwhile.
 */
export function finishOrder(db: Db, requestId: string, value: SwapResult, now: number): Promise<SwapResult> {
  return step(db, "finish", () =>
    db.transaction(async (tx) => {
      const order = await locked(tx, requestId, now);
      return order ? finishIn(tx, order, value, now) : value;
    }),
  );
}

/**
 * Records the answer of Jupiter's execute in one transaction. `value` null is a Failed answer: it marks the order so
 * no run sends it again. A landed result that a settle pass stored meanwhile wins and is returned ("unknown" when it is
 * gone). Else a Failed answer gives "unknown", and a Success finishes the order (`finishIn`).
 */
export function afterJupiter(db: Db, requestId: string, value: SwapResult | null, now: number): Promise<SwapResult | "unknown"> {
  return step(db, "finish", () =>
    db.transaction(async (tx) => {
      const order = await locked(tx, requestId, now);
      if (!order) return value ?? "unknown";
      if (value === null) await tx.query("UPDATE swap_orders SET jupiter_failed = true WHERE request_id = $1", [requestId]);
      const meanwhile = settledMeanwhile(order);
      if (meanwhile) return meanwhile;
      return value === null ? "unknown" : finishIn(tx, order, value, now);
    }),
  );
}

/**
 * Closes a dead order in one transaction: an order that still holds its cap counts gives them back and becomes
 * refunded, so the counts come back once, and the expired marker lives 10 minutes. From a run, a landed result that a
 * settle pass stored meanwhile wins and is returned ("unknown" when it is gone). From a settle pass, an order that left
 * the settle list meanwhile stays as it is ("left").
 */
export function expireOrder(db: Db, requestId: string, now: number, from: "run" | "settle"): Promise<Answer | "unknown" | "left"> {
  return step(db, "expire", () =>
    db.transaction(async (tx) => {
      const order = await locked(tx, requestId, now);
      if (!order) return from === "run" ? "expired" : "left";
      if (from === "settle" && order.phase !== "settling") return "left";
      const meanwhile = from === "run" ? settledMeanwhile(order) : undefined;
      if (meanwhile) return meanwhile;
      if (order.counts === "held") await giveBackIn(tx, order.capDay, order.capKeys);
      await tx.query(
        "UPDATE swap_orders SET counts = CASE WHEN counts = 'held' THEN 'refunded' ELSE counts END, phase = 'closed', result = '\"expired\"'::jsonb, " +
          "result_expires_at = $2::bigint WHERE request_id = $1",
        [requestId, now + RESULT_TTL_MS],
      );
      return "expired";
    }),
  );
}
