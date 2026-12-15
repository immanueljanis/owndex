import { randomUUID } from "node:crypto";
import { addIn, giveBackIn, takeIn, utcDay } from "./counts.ts";
import { failureCode, schemaOnce, type Db, type Sql } from "./db.ts";
import { AppError } from "./http.ts";
import type { ExecuteResult } from "./jupiter.ts";
import { DAY_MS } from "./parse.ts";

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
 * `claim` is the id of the last execute claim that no release ended, or null. `answer` is the stored answer while it
 * lives (10 minutes), else null.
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
  claim: string | null;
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

/**
 * How far a settle start may lie before the start of the last pass and still count as jitter, not as a clock that
 * stepped back: the skew of two replica clocks, or two calls that read the clock before their start statements ran in
 * the other order. A start inside it runs no pass and leaves the shared start time as it is.
 */
export const CLOCK_JITTER_MS = 60000;
export const RECOVERED_MAX = 1000;

/**
 * How long an execute claim stays live, from the claim and again from `markSent`. It is longer than the longest run:
 * two lookups, a block height read and a blockhash check of 8 seconds each, the Jupiter execute call of 40 seconds, and
 * the database steps between them (5 seconds for a connection and 5 for each statement). A claim of a process that was
 * killed ends after it; a shutdown releases the claims of its runs (`releaseHolds` in packages/core/swap.ts).
 */
export const CLAIM_LEASE_MS = 180000;

/**
 * How long a settle pass keeps the orders it took, so the pass of another replica takes other orders. A pass gives
 * them back when it ends; the lease only ends the hold of a pass that stopped.
 */
export const SETTLE_LEASE_MS = 120000;

/**
 * How long after its start a settle pass still begins to check an order. The 30 seconds from here to the end of its
 * lease cover the last order: a blockhash check and a lookup of 8 seconds each, and the database step after them. A
 * batch of 20 orders with slow RPC calls can need more time; the next pass takes the orders that are left.
 */
export const SETTLE_BUDGET_MS = 90000;

/**
 * The age at which a row of an order that is still being placed counts as left by a stopped process: the next order of
 * its wallet or a settle pass deletes it and gives its cap counts back. A placement (mint check, Jupiter order, two
 * guards) ends well before it.
 */
export const PLACING_TTL_MS = 120000;

const KEEP_MS = 7 * DAY_MS;
const KEEP_BATCH = 1000;

/**
 * The most placing rows that one settle pass deletes, each in its own transaction. Later passes delete the next ones.
 */
export const SWEEP_BATCH = 20;
const WALLET_LOCK = "SELECT pg_advisory_xact_lock(1, hashtext($1))";

const START =
  "UPDATE swap_settle SET last_pass_at = $1::bigint WHERE id = 1 " +
  "AND (last_pass_at IS NULL OR $1::bigint >= last_pass_at + $2::bigint OR $1::bigint < last_pass_at - $6::bigint) " +
  "AND (EXISTS (SELECT 1 FROM swap_orders WHERE phase = 'settling') " +
  "OR EXISTS (SELECT 1 FROM swap_orders WHERE phase = 'pending' AND signed_at <= $1::bigint - $3::bigint) " +
  "OR EXISTS (SELECT 1 FROM swap_orders WHERE phase = 'placing' AND created_at <= $1::bigint - $4::bigint) " +
  "OR EXISTS (SELECT 1 FROM swap_orders WHERE result_expires_at <= $1::bigint) " +
  "OR EXISTS (SELECT 1 FROM swap_answers WHERE expires_at <= $1::bigint) " +
  "OR EXISTS (SELECT 1 FROM swap_orders WHERE created_at <= $1::bigint - $5::bigint)) RETURNING 1";
const TIDY =
  "WITH moved AS (" +
  "UPDATE swap_orders SET phase = 'settling', settle_since = $1::bigint WHERE request_id IN (" +
  "SELECT request_id FROM swap_orders WHERE phase = 'pending' AND signed_at <= $1::bigint - $2::bigint FOR UPDATE SKIP LOCKED) RETURNING 1" +
  "), ended AS (" +
  "UPDATE swap_orders SET result_expires_at = NULL WHERE request_id IN (" +
  "SELECT request_id FROM swap_orders WHERE result_expires_at <= $1::bigint FOR UPDATE SKIP LOCKED) RETURNING 1" +
  "), forgotten AS (" +
  "DELETE FROM swap_answers WHERE expires_at <= $1::bigint RETURNING 1" +
  ") SELECT (SELECT count(*) FROM moved)::int AS moved, EXISTS (SELECT 1 FROM swap_orders WHERE phase = 'settling') AS settling";
const FORGET_OLD =
  "DELETE FROM swap_orders WHERE request_id IN (" +
  "SELECT request_id FROM swap_orders WHERE created_at <= $1::bigint LIMIT $2::int FOR UPDATE SKIP LOCKED)";
const OVERFLOW =
  "UPDATE swap_orders SET phase = 'closed' WHERE request_id IN (SELECT request_id FROM swap_orders WHERE phase = 'settling' " +
  "ORDER BY settle_since DESC, signed_at DESC, request_id COLLATE \"C\" DESC OFFSET $1::int FOR UPDATE SKIP LOCKED)";
const READY =
  "UPDATE swap_orders SET settle_claim = $5, settle_until = $3::bigint WHERE request_id IN (SELECT request_id FROM swap_orders WHERE phase = 'settling' " +
  "AND last_valid_block_height < $1::bigint AND (settle_until IS NULL OR settle_until <= $2::bigint) " +
  "ORDER BY settle_since, signed_at, request_id COLLATE \"C\" LIMIT $4::int FOR UPDATE SKIP LOCKED) RETURNING *";
const REMEMBER =
  "INSERT INTO swap_answers (signature, result, expires_at) SELECT $1, $2::jsonb, $3::bigint " +
  "WHERE (SELECT count(*) FROM swap_answers WHERE expires_at > $4::bigint) + (SELECT count(*) FROM swap_orders WHERE result_expires_at > $4::bigint) < $5::int " +
  "ON CONFLICT (signature) DO UPDATE SET result = EXCLUDED.result, expires_at = EXCLUDED.expires_at";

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
  claim: string | null;
  result: Answer | null;
  result_expires_at: unknown;
};

const schemas = new WeakMap<Db, ReturnType<typeof schemaOnce>>();
const loggedStacks = new Set<string>();
const STACKS_MAX = 100;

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
    claim: row.claim,
    answer: expiresAt !== null && expiresAt > now ? row.result : null,
  };
}

/**
 * Logs the stack frames of an unexpected error once per error name and throw site (its top frame), at most
 * `STACKS_MAX` times per process. An error is unexpected when it has no SQLSTATE, no Node code and no known failure
 * text, so `failureCode` gives only its name, which cannot locate a bug. Only the lines of the frames are logged, never
 * the message, which can hold the database host.
 */
function logStackOnce(err: unknown): void {
  if (!(err instanceof Error) || failureCode(err) !== err.name) return;
  const frames = (err.stack ?? "").split("\n").filter((line) => /^\s+at /.test(line));
  const site = `${err.name} ${frames[0]}`;
  if (frames.length === 0 || loggedStacks.has(site) || loggedStacks.size >= STACKS_MAX) return;
  loggedStacks.add(site);
  console.error(`swap: ${err.name} at\n${frames.join("\n")}`);
}

/**
 * Runs one database step of the swap state after the schema steps. An AppError passes as it is. Any other failure logs
 * one line with the step and the error code only, and throws BUSY, so no swap step goes on without its state. An
 * unexpected error also logs its stack frames once (`logStackOnce`).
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
    logStackOnce(err);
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
 * wallet, so the checks and the new row are one step for every replica. First it deletes the placing rows of the wallet
 * older than `PLACING_TTL_MS` and gives their cap counts back, so an order that a stopped process left never blocks the
 * wallet until a settle pass runs. Then the checks: "swap-pending" when another order of the
 * wallet has a started execute and is open, "open-limit" when the wallet's open orders (being placed, pending or in the
 * settle list) number `maxOpenOrders`, "cap-limit" when the all-or-nothing take of the wallet cap and the global cap of
 * the current UTC day fails. Else it takes both cap counts and inserts the placing row that holds them.
 * Lock order: the wallet lock, the old placing rows of the wallet, the day counts by day and then by sorted key, and
 * last the new row, whose random id no other call can wait for. The old rows give back by day, because two wallets that
 * give back for two days in crossed order could wait for each other on the count of all wallets.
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
      const left = (
        await tx.query("DELETE FROM swap_orders WHERE wallet = $1 AND phase = 'placing' AND created_at <= $2::bigint RETURNING cap_day, cap_keys", [wallet, now - PLACING_TTL_MS])
      ).rows as Row[];
      for (const row of left.sort((a, b) => a.cap_day.localeCompare(b.cap_day))) await giveBackIn(tx, row.cap_day, row.cap_keys);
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
 */
function deletePlacing(db: Db, id: string): Promise<void> {
  return step(db, "give back", () =>
    db.transaction(async (tx) => {
      const [row] = (await tx.query("DELETE FROM swap_orders WHERE request_id = $1 AND phase = 'placing' RETURNING cap_day, cap_keys", [id])).rows as Row[];
      if (row) await giveBackIn(tx, row.cap_day, row.cap_keys);
    }),
  );
}

/**
 * `deletePlacing` for an order that failed. It never rejects; a failure logs one line, and the next order of the wallet
 * or a settle pass deletes the row later.
 */
export function dropPlacing(db: Db, id: string): Promise<void> {
  return quietly(deletePlacing(db, id));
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
 * returns the claimed order, whose `claim` is the id of this claim. "claimed" means a live claim of another run holds
 * it, or the order closed meanwhile; the caller then answers OUTCOME_UNKNOWN and the client asks again.
 */
export function claimOrder(db: Db, order: SwapOrder, now: number): Promise<SwapOrder | "swap-pending" | "claimed"> {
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
      const [row] = (
        await tx.query(
          "UPDATE swap_orders SET started = true, claim = $2, claimed_until = $3::bigint WHERE request_id = $1 AND phase IN ('pending', 'settling') " +
            "AND (claimed_until IS NULL OR claimed_until <= $4::bigint) RETURNING *",
          [order.requestId, randomUUID(), now + CLAIM_LEASE_MS, now],
        )
      ).rows as Row[];
      return row ? orderOf(row, now) : "claimed";
    }),
  );
}

/**
 * Ends the claim of a run that ended, as `claimOrder` returned its order. A later claim of another run stays. It never
 * rejects; a claim that could not end lives until its lease ends.
 */
export function releaseClaim(db: Db, order: SwapOrder): Promise<void> {
  return quietly(
    step(db, "release", () => db.query("UPDATE swap_orders SET claim = NULL, claimed_until = NULL WHERE request_id = $1 AND claim = $2", [order.requestId, order.claim])),
  );
}

/**
 * Records that a run calls Jupiter's execute for its claimed order, and starts the lease of the claim again, so the
 * lease covers that call. It changes the row and resolves true only while the run still holds its claim and the order is
 * still open. The run calls Jupiter only after true: after false, another run can hold the order, or a settle pass
 * decided it.
 */
export function markSent(db: Db, order: SwapOrder, now: number): Promise<boolean> {
  return step(db, "mark sent", async () => {
    const { rows } = await db.query(
      "UPDATE swap_orders SET sent = true, claimed_until = $3::bigint WHERE request_id = $1 AND claim = $2 AND phase IN ('pending', 'settling') RETURNING 1",
      [order.requestId, order.claim, now + CLAIM_LEASE_MS],
    );
    return rows.length > 0;
  });
}

/**
 * Stores the result of a landing read from the chain and closes the order, with the retake of a refunded order, in one
 * transaction (`finishIn`), also when the order was closed meanwhile. It needs no claim, because the landing is true
 * whoever read it, and a second store changes no count.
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
 * Records the answer of Jupiter's execute for the claimed order of a run in one transaction. `value` null is a Failed
 * answer: it marks the order so no run sends it again. That mark needs no claim, because it only ends sends. A landed
 * result that a settle pass stored meanwhile wins and is returned ("unknown" when it is gone). Else a Failed answer
 * gives "unknown", and a Success finishes the order (`finishIn`) only while the run still holds its claim. A run that
 * lost its claim changes neither the order nor its counts and gives "unknown": the run that holds the order, or the
 * next call, reads the landing from the chain.
 */
export function afterJupiter(db: Db, claimed: SwapOrder, value: SwapResult | null, now: number): Promise<SwapResult | "unknown"> {
  return step(db, "finish", () =>
    db.transaction(async (tx) => {
      const order = await locked(tx, claimed.requestId, now);
      if (!order) return value ?? "unknown";
      if (value === null) await tx.query("UPDATE swap_orders SET jupiter_failed = true WHERE request_id = $1", [order.requestId]);
      const meanwhile = settledMeanwhile(order);
      if (meanwhile) return meanwhile;
      return value === null || order.claim !== claimed.claim ? "unknown" : finishIn(tx, order, value, now);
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

/**
 * Takes an order off the settle list with its counts kept, only while it is still on the list.
 */
export async function giveUp(db: Db, requestId: string): Promise<void> {
  await step(db, "give up", () => db.query("UPDATE swap_orders SET phase = 'closed' WHERE request_id = $1 AND phase = 'settling'", [requestId]));
}

/**
 * The start of a settle pass, which every swap call runs: one UPDATE of the one row of `swap_settle`, the shared start
 * time of the last pass of all replicas. It moves that time to `now` and allows the pass only when the last pass
 * started 5 seconds or more before `now`, or more than `CLOCK_JITTER_MS` (60 seconds) after it (a clock that stepped
 * back), and when the pass has work: an order on the settle list, a pending order past its 2 minutes, a placing row
 * older than `PLACING_TTL_MS`, an ended result or recovered answer, or a row older than 7 days. Each probe of that work
 * reads one index of steps 10 to 13 and stops at its first row, so the statement costs the same at any table size. The
 * work itself runs in the pass (`tidySettle`).
 */
export function startSettle(db: Db, now: number): Promise<boolean> {
  return step(db, "settle start", async () => {
    const { rows } = await db.query(START, [now, SETTLE_INTERVAL_MS, PENDING_TTL_MS, PLACING_TTL_MS, KEEP_MS, CLOCK_JITTER_MS]);
    return rows.length > 0;
  });
}

/**
 * The first step of a settle pass: pending orders past their 2 minutes enter the settle list (`settle_since` = `now`),
 * ended results and recovered answers stop counting, and a move that fills the list over 1000 orders then closes its
 * oldest orders without a refund. Then it deletes at most 1000 rows older than 7 days; a pass after it deletes the next
 * ones. True when the settle list holds an order, so the pass needs the chain.
 */
export function tidySettle(db: Db, now: number): Promise<boolean> {
  return step(db, "settle tidy", async () => {
    const [tidy] = (await db.query(TIDY, [now, PENDING_TTL_MS])).rows as { moved: number; settling: boolean }[];
    if (tidy.moved > 0) await db.query(OVERFLOW, [SETTLING_MAX]);
    await db.query(FORGET_OLD, [now - KEEP_MS, KEEP_BATCH]);
    return tidy.moved > 0 || tidy.settling;
  });
}

/**
 * Deletes the `SWEEP_BATCH` oldest placing rows older than `PLACING_TTL_MS`, which a stopped process left, and gives
 * their cap counts back. Each row has its own transaction, so no transaction holds the counts of two wallets. The first
 * database failure rejects, so a database that answers nothing costs one failed step and not one for each row.
 */
export async function sweepPlacings(db: Db, now: number): Promise<void> {
  const { rows } = await step(db, "sweep", () =>
    db.query("SELECT request_id FROM swap_orders WHERE phase = 'placing' AND created_at <= $1::bigint ORDER BY created_at LIMIT $2::int", [now - PLACING_TTL_MS, SWEEP_BATCH]),
  );
  for (const row of rows as Row[]) await deletePlacing(db, row.request_id);
}

/**
 * Takes the orders that are not ready (`lastValidBlockHeight` at or above `height`) off the settle list with their
 * counts kept, once they entered it 10 minutes or more before `now`.
 */
export async function dropUnready(db: Db, height: number, now: number): Promise<void> {
  await step(db, "give up", () =>
    db.query("UPDATE swap_orders SET phase = 'closed' WHERE phase = 'settling' AND last_valid_block_height >= $1::bigint AND settle_since <= $2::bigint", [
      height,
      now - SETTLE_GIVE_UP_MS,
    ]),
  );
}

/**
 * Takes the 20 oldest ready orders of the settle list (`lastValidBlockHeight` below `height`) that no other pass holds,
 * with `FOR UPDATE SKIP LOCKED`, and holds them for `SETTLE_LEASE_MS` from `now` (the start of the pass) under a new
 * claim id. Oldest first: by the time each entered the list, then the signing time and the request id.
 */
export function claimReady(db: Db, height: number, now: number): Promise<{ claim: string; orders: SwapOrder[] }> {
  return step(db, "settle claim", async () => {
    const claim = randomUUID();
    const { rows } = await db.query(READY, [height, now, now + SETTLE_LEASE_MS, SETTLE_BATCH, claim]);
    const key = (order: SwapOrder) => [order.settleSince ?? 0, order.signedAt, order.requestId] as const;
    const orders = (rows as Row[])
      .map((row) => orderOf(row, now))
      .sort((a, b) => {
        const [x, y] = [key(a), key(b)];
        return x[0] - y[0] || x[1] - y[1] || (x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0);
      });
    return { claim, orders };
  });
}

/**
 * Ends the hold of a settle pass on its orders, only where its claim id still holds them: an order that a later pass
 * took after the lease ended stays with that pass. It never rejects; a hold that could not end lives until its lease
 * ends.
 */
export function releaseSettle(db: Db, claim: string, requestIds: string[]): Promise<void> {
  if (requestIds.length === 0) return Promise.resolve();
  return quietly(
    step(db, "settle release", () =>
      db.query("UPDATE swap_orders SET settle_claim = NULL, settle_until = NULL WHERE request_id = ANY($1) AND settle_claim = $2", [requestIds, claim]),
    ),
  );
}

/**
 * The live answers for a fee payer signature: a recovered answer, else a final result of any order with that signature
 * (whatever its request id), and whether an open order (pending or on the settle list) holds the signature.
 */
export function storedAnswer(db: Db, signature: string, now: number): Promise<{ answer: Answer | undefined; held: boolean }> {
  return step(db, "read", async () => {
    const [row] = (
      await db.query(
        "SELECT (SELECT result FROM swap_answers WHERE signature = $1 AND expires_at > $2::bigint) AS recovered, " +
          "(SELECT result FROM swap_orders WHERE payer_signature = $1 AND result_expires_at > $2::bigint AND result <> '\"expired\"'::jsonb LIMIT 1) AS final, " +
          "EXISTS (SELECT 1 FROM swap_orders WHERE payer_signature = $1 AND phase IN ('pending', 'settling')) AS held",
        [signature, now],
      )
    ).rows as { recovered: Answer | null; final: SwapResult | null; held: boolean }[];
    return { answer: row.recovered ?? row.final ?? undefined, held: row.held };
  });
}

/**
 * Stores an answer of the recovery path under its signature for 10 minutes, while the live results and answers number
 * fewer than 1000. It never rejects; a failure logs one line, and the next call reads the chain again.
 */
export function remember(db: Db, signature: string, answer: Answer, now: number): Promise<void> {
  return quietly(step(db, "remember", () => db.query(REMEMBER, [signature, JSON.stringify(answer), now + RESULT_TTL_MS, now, RECOVERED_MAX])));
}

/**
 * The number of pending orders, of orders on the settle list, and of live results and recovered answers, as of the
 * last settle start.
 */
export async function swapStateSize(db: Db): Promise<{ pending: number; results: number; settling: number }> {
  return step(db, "read", async () => {
    const [row] = (
      await db.query(
        "SELECT count(*) FILTER (WHERE phase = 'pending')::int AS pending, " +
          "(count(*) FILTER (WHERE result_expires_at IS NOT NULL) + (SELECT count(*) FROM swap_answers))::int AS results, " +
          "count(*) FILTER (WHERE phase = 'settling')::int AS settling FROM swap_orders",
      )
    ).rows as { pending: number; results: number; settling: number }[];
    return { pending: row.pending, results: row.results, settling: row.settling };
  });
}
