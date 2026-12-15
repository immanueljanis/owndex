import { afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { Keypair, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import pg from "pg";
import { pgDayCounts } from "./counts.ts";
import { POOL_OPTIONS, STEP_LOCK_WAIT_MS, applySchemaSteps, poolDb, type Db } from "./db.ts";
import { pgRateWindows } from "./rate-limit.ts";
import {
  PLACING_TTL_MS,
  afterJupiter,
  claimOrder,
  claimReady,
  expireOrder,
  finishOrder,
  openPlacing,
  readOrder,
  releaseSettle,
  startSettle,
  storeOrder,
  sweepPlacings,
  type SwapResult,
} from "./swap-orders.ts";
import type { SwapDeps } from "./swap.ts";

/**
 * Lock tests against a real PostgreSQL server, which PGlite (one session) cannot show. They run only when
 * `TEST_DATABASE_URL` is set, and they drop and make again the public schema of that database, so point it at a
 * throwaway database only, for example a temporary `postgres:17-alpine` container. The file refuses to run against
 * any other server (`throwaway`).
 */
const url = process.env.TEST_DATABASE_URL;
if (url && !throwaway(url)) {
  throw new Error("TEST_DATABASE_URL must name the host localhost or 127.0.0.1, or a database whose name contains test, because these tests drop its public schema");
}
const options = { skip: url ? false : "TEST_DATABASE_URL is not set", timeout: 60000 };

/**
 * True for a connection URL whose host is `localhost` or `127.0.0.1`, or whose database name contains `test`. A URL
 * that does not parse is not a throwaway database.
 */
function throwaway(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { hostname, pathname } = new URL(value);
  return hostname === "localhost" || hostname === "127.0.0.1" || decodeURIComponent(pathname.slice(1)).includes("test");
}
const DAY = "2026-12-14";
const pools: pg.Pool[] = [];
const sessions: pg.Client[] = [];

/**
 * A pool with the options of production, with `max` clients. Only the wait for a free client is longer: a test queues
 * hundreds of calls on a few clients, and on a loaded machine the last ones wait longer than 5 seconds.
 */
function newPool(max = 5): pg.Pool {
  const pool = new pg.Pool({ connectionString: url, ...POOL_OPTIONS, connectionTimeoutMillis: 30000, max });
  pool.on("error", () => {});
  pools.push(pool);
  return pool;
}

/**
 * One plain client with no timeouts, as another session that holds a lock.
 */
async function session(): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", () => {});
  sessions.push(client);
  await client.connect();
  return client;
}

before(async () => {
  if (!url) return;
  const admin = await session();
  await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
});

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((client) => client.end().catch(() => {})));
  await Promise.all(pools.splice(0).map((pool) => pool.end()));
});

test("two replicas that start together apply each schema step once", options, async () => {
  const admin = await session();
  await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  const steps = ["CREATE TABLE marks (n integer NOT NULL)", "INSERT INTO marks VALUES (1)", "INSERT INTO marks VALUES (2)"];
  await Promise.all(Array.from({ length: 6 }, (_, i) => applySchemaSteps(poolDb(newPool(2)), steps.slice(0, 2 + (i % 2)))));
  assert.deepEqual((await admin.query("SELECT n FROM marks ORDER BY n")).rows, [{ n: 1 }, { n: 2 }]);
  assert.deepEqual((await admin.query("SELECT id FROM schema_steps ORDER BY id")).rows, [{ id: 1 }, { id: 2 }, { id: 3 }]);
  await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
});

test("the step runner finishes a step slower than the statement limit, and a step that waits behind a lock fails after the lock wait", options, async () => {
  const admin = await session();
  await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  const pool = new pg.Pool({ connectionString: url, max: 1, statement_timeout: 200 });
  pools.push(pool);
  const db = poolDb(pool);
  const steps = ["CREATE TABLE marks (n integer NOT NULL)", "SELECT pg_sleep(0.5)"];
  await applySchemaSteps(db, steps);
  await admin.query("BEGIN");
  await admin.query("LOCK TABLE marks IN ACCESS SHARE MODE");
  const started = performance.now();
  await assert.rejects(applySchemaSteps(db, [...steps, "ALTER TABLE marks ADD COLUMN m integer"]), { code: "55P03" });
  const waited = performance.now() - started;
  assert.ok(waited >= STEP_LOCK_WAIT_MS - 500 && waited < STEP_LOCK_WAIT_MS + 2000, `waited ${Math.round(waited)} ms`);
  await admin.query("ROLLBACK");
  await applySchemaSteps(db, [...steps, "ALTER TABLE marks ADD COLUMN m integer"]);
  assert.deepEqual((await admin.query("SELECT id FROM schema_steps ORDER BY id")).rows, [{ id: 1 }, { id: 2 }, { id: 3 }]);
  await admin.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
});

test("parallel takes on a pool of 5 against one hot key pass the limit exactly, for the day counts and the rate windows", options, async () => {
  const first = poolDb(newPool());
  const second = poolDb(newPool());
  const counts = [pgDayCounts(first), pgDayCounts(second)];
  const taken = await Promise.all(Array.from({ length: 200 }, (_, i) => counts[i % 2].take(DAY, [["hot", 120]])));
  assert.equal(taken.filter(Boolean).length, 120);
  const pairs = await Promise.all(Array.from({ length: 200 }, (_, i) => counts[i % 2].take(DAY, [[`swap:w${i % 7}`, 10], ["swap:all", 50]])));
  assert.equal(pairs.filter(Boolean).length, 50);
  const windows = [pgRateWindows(first), pgRateWindows(second)];
  const passed = await Promise.all(Array.from({ length: 200 }, (_, i) => windows[i % 2].take("hot", 120, 60000, 1000 + i)));
  assert.equal(passed.filter(Boolean).length, 120);
});

test("takes of two keys in crossed order never deadlock", options, async () => {
  const counts = pgDayCounts(poolDb(newPool()));
  const results = await Promise.allSettled(
    Array.from({ length: 300 }, (_, i) =>
      counts.take(DAY, i % 2 ? [["cross:a", 1000], ["cross:b", 1000]] : [["cross:b", 1000], ["cross:a", 1000]]),
    ),
  );
  assert.deepEqual(
    results.filter((result) => result.status === "rejected"),
    [],
  );
  assert.equal(results.filter((result) => result.status === "fulfilled" && result.value).length, 300);
});

test("a row lock that another session holds gives BUSY within the statement timeout", options, async (t) => {
  t.mock.method(console, "error", () => {});
  const counts = pgDayCounts(poolDb(newPool()));
  const windows = pgRateWindows(poolDb(newPool()));
  assert.equal(await counts.take(DAY, [["locked", 9], ["other", 9]]), true);
  assert.equal(await windows.take("locked", 9, 600000, 0), true);
  const holder = await session();
  await holder.query("BEGIN");
  await holder.query("SELECT * FROM daily_counts WHERE key = 'locked' FOR UPDATE");
  await holder.query("SELECT * FROM rate_windows WHERE key = 'locked' FOR UPDATE");
  for (const check of [
    () => counts.take(DAY, [["locked", 9]]),
    () => counts.take(DAY, [["locked", 9], ["other", 9]]),
    () => windows.take("locked", 9, 600000, 1),
  ]) {
    const started = performance.now();
    await assert.rejects(check(), { code: "BUSY" });
    const waited = performance.now() - started;
    assert.ok(waited >= 4500 && waited < 6500, `waited ${Math.round(waited)} ms`);
  }
  await holder.query("ROLLBACK");
  assert.equal(await counts.take(DAY, [["locked", 9], ["other", 9]]), true);
});

test("a backend killed in the middle of a transaction gives BUSY, and its client leaves the pool", options, async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const pool = newPool();
  const counts = pgDayCounts(poolDb(pool));
  assert.equal(await counts.take(DAY, [["killed:a", 9], ["killed:b", 9]]), true);
  const holder = await session();
  await holder.query("BEGIN");
  await holder.query("SELECT * FROM daily_counts WHERE key = 'killed:b' FOR UPDATE");
  const waiting = counts.take(DAY, [["killed:a", 9], ["killed:b", 9]]);
  let pid: number | undefined;
  for (let i = 0; i < 50 && pid === undefined; i++) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    const found = await holder.query("SELECT pid FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE 'INSERT INTO daily_counts%'");
    pid = found.rows[0]?.pid;
  }
  assert.ok(pid, "a take waits for the row lock");
  const total = pool.totalCount;
  await holder.query("SELECT pg_terminate_backend($1)", [pid]);
  await assert.rejects(waiting, { code: "BUSY" });
  await holder.query("ROLLBACK");
  assert.equal(pool.totalCount, total - 1);
  assert.ok(log.mock.calls.some((call) => String(call.arguments[0]).startsWith("counts: take failed (57P01)")), log.mock.calls.map((call) => call.arguments.join(" ")).join("; "));
  assert.equal(await counts.take(DAY, [["killed:a", 9], ["killed:b", 9]]), true);
});

test("two replicas that place orders of one wallet at the same time pass the open-order limit exactly", options, async () => {
  const replicas = [poolDb(newPool()), poolDb(newPool())];
  const caps = { dailyCap: 100, globalDailyCap: 1000, maxOpenOrders: 2 };
  const placed = await Promise.all(Array.from({ length: 40 }, (_, i) => openPlacing(replicas[i % 2], "W1", Date.parse(`${DAY}T12:00:00Z`), caps)));
  assert.equal(placed.filter((outcome) => typeof outcome === "object").length, 2);
  assert.equal(placed.filter((outcome) => outcome === "open-limit").length, 38);
  const admin = await session();
  assert.deepEqual((await admin.query("SELECT key, count FROM daily_counts WHERE day = $1 AND key = 'swap:W1'", [DAY])).rows, [{ key: "swap:W1", count: 2 }]);
});

test("two replicas that claim one order at the same time give it to one run only", options, async () => {
  const replicas = [poolDb(newPool()), poolDb(newPool())];
  const now = Date.parse(`${DAY}T12:00:00Z`);
  const caps = { dailyCap: 100, globalDailyCap: 1000, maxOpenOrders: 2 };
  for (let round = 0; round < 10; round++) {
    const placing = await openPlacing(replicas[0], `W2-${round}`, now, caps);
    assert.equal(typeof placing, "object");
    const requestId = `order-${round}`;
    const fields = { requestId, message: "m", payerSignature: `sig-${round}`, blockhash: "b", lastValidBlockHeight: 1000, signedAt: now };
    assert.equal(await storeOrder(replicas[0], (placing as { id: string }).id, fields), "stored");
    const order = await readOrder(replicas[0], requestId, now);
    assert.ok(order);
    const claims = await Promise.all(Array.from({ length: 10 }, (_, i) => claimOrder(replicas[i % 2], order, now)));
    assert.equal(claims.filter((claim) => typeof claim === "object").length, 1, `round ${round}`);
    assert.equal(claims.filter((claim) => claim === "claimed").length, 9, `round ${round}`);
  }
});

const RACE_DAY = "2026-12-20";
const RACE_NOW = Date.parse(`${RACE_DAY}T12:00:00Z`);
const NO_CAPS = { dailyCap: 1000, globalDailyCap: 100000, maxOpenOrders: 1000 };

/**
 * Applies the schema steps and empties the swap orders, the day counts and the start time of the last settle pass.
 */
async function emptySwaps(admin: pg.Client): Promise<void> {
  await applySchemaSteps(poolDb(newPool(1)));
  await admin.query("TRUNCATE swap_orders, daily_counts; UPDATE swap_settle SET last_pass_at = NULL");
}

/**
 * Places and stores one pending order of `wallet`, signed at `RACE_NOW`, and returns its request id.
 */
async function pendingOrder(db: Db, wallet: string, requestId: string): Promise<string> {
  const placing = await openPlacing(db, wallet, RACE_NOW, NO_CAPS);
  assert.ok(typeof placing === "object");
  const fields = { requestId, message: "m", payerSignature: `sig-${requestId}`, blockhash: "b", lastValidBlockHeight: 1000, signedAt: RACE_NOW };
  assert.equal(await storeOrder(db, placing.id, fields), "stored");
  return requestId;
}

/**
 * The day count of one key on `day`, 0 without a row.
 */
async function countOf(client: pg.Client, key: string, day = RACE_DAY): Promise<number> {
  return (await client.query("SELECT count FROM daily_counts WHERE day = $1 AND key = $2", [day, key])).rows[0]?.count ?? 0;
}

/**
 * Runs `calls` while another session holds the day count row of `key`, so a call that gives a count of that key back
 * stops in the middle of its transaction. Each call starts once the calls before it wait for a lock or ended. Then the
 * session lets the row go.
 */
async function whileHeld<T>(key: string, calls: (() => Promise<T>)[]): Promise<T[]> {
  const holder = await session();
  const watcher = await session();
  await holder.query("BEGIN");
  await holder.query("SELECT 1 FROM daily_counts WHERE day = $1 AND key = $2 FOR UPDATE", [RACE_DAY, key]);
  let ended = 0;
  const started: Promise<T>[] = [];
  for (const call of calls) {
    started.push(call().finally(() => (ended += 1)));
    for (let i = 0; i < 100; i++) {
      const { rows } = await watcher.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
      if (rows[0].n + ended >= started.length) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  await holder.query("ROLLBACK");
  return Promise.all(started);
}

test("two replicas that call one order dead at the same time give its counts back once", options, async () => {
  const replicas = [poolDb(newPool()), poolDb(newPool())];
  const admin = await session();
  for (const [first, second] of [["run", "run"], ["run", "settle"], ["settle", "settle"]] as const) {
    const wallet = `Dead-${first}-${second}`;
    const id = await pendingOrder(replicas[0], wallet, `${wallet}-1`);
    await pendingOrder(replicas[0], wallet, `${wallet}-2`);
    await pendingOrder(replicas[0], wallet, `${wallet}-3`);
    await admin.query("UPDATE swap_orders SET phase = 'settling', settle_since = $2 WHERE request_id = $1", [id, RACE_NOW]);
    const all = await countOf(admin, "swap:all");
    await whileHeld(`swap:${wallet}`, [() => expireOrder(replicas[0], id, RACE_NOW, first), () => expireOrder(replicas[1], id, RACE_NOW, second)]);
    assert.equal(await countOf(admin, `swap:${wallet}`), 2, wallet);
    assert.equal(await countOf(admin, "swap:all"), all - 1, wallet);
    assert.deepEqual((await admin.query("SELECT phase, counts FROM swap_orders WHERE request_id = $1", [id])).rows, [{ phase: "closed", counts: "refunded" }]);
  }
});

test("an order that one replica calls dead while another stores its landing ends as landed with its counts", options, async () => {
  const replicas = [poolDb(newPool()), poolDb(newPool())];
  const admin = await session();
  for (const from of ["run", "settle"] as const) {
    for (const store of ["finish", "jupiter"] as const) {
      const wallet = `Landed-${from}-${store}`;
      const id = await pendingOrder(replicas[0], wallet, `${wallet}-1`);
      await pendingOrder(replicas[0], wallet, `${wallet}-2`);
      const order = await readOrder(replicas[0], id, RACE_NOW);
      assert.ok(order);
      const claimed = await claimOrder(replicas[1], order, RACE_NOW);
      assert.ok(typeof claimed === "object");
      await admin.query("UPDATE swap_orders SET phase = 'settling', settle_since = $2 WHERE request_id = $1", [id, RACE_NOW]);
      const all = await countOf(admin, "swap:all");
      const value: SwapResult = { status: "Success", signature: order.payerSignature, code: 0, error: null, requestId: id };
      const [, stored] = await whileHeld<unknown>(`swap:${wallet}`, [
        () => expireOrder(replicas[0], id, RACE_NOW, from),
        () => (store === "finish" ? finishOrder(replicas[1], id, value, RACE_NOW) : afterJupiter(replicas[1], claimed, value, RACE_NOW)),
      ]);
      assert.deepEqual(stored, value, wallet);
      assert.deepEqual((await admin.query("SELECT phase, counts, result FROM swap_orders WHERE request_id = $1", [id])).rows, [{ phase: "closed", counts: "kept", result: value }], wallet);
      assert.equal(await countOf(admin, `swap:${wallet}`), 2, wallet);
      assert.equal(await countOf(admin, "swap:all"), all, wallet);
    }
  }
});

test("two replicas that start a settle pass at the same time start one, and their passes take different orders", options, async () => {
  const replicas = [poolDb(newPool()), poolDb(newPool())];
  const admin = await session();
  await emptySwaps(admin);
  for (let i = 0; i < 40; i++) await pendingOrder(replicas[i % 2], `Settle-${i}`, `settle-${String(i).padStart(2, "0")}`);
  await admin.query("UPDATE swap_orders SET phase = 'settling', settle_since = $1", [RACE_NOW]);
  for (let round = 0; round < 10; round++) {
    const starts = await Promise.all(Array.from({ length: 10 }, (_, i) => startSettle(replicas[i % 2], RACE_NOW + round * 5000)));
    assert.equal(starts.filter(Boolean).length, 1, `round ${round}`);
    const holds = await Promise.all(replicas.map((db) => claimReady(db, 2000, RACE_NOW)));
    const ids = holds.flatMap((hold) => hold.orders.map((order) => order.requestId));
    assert.deepEqual([ids.length, new Set(ids).size], [40, 40], `round ${round}`);
    await Promise.all(holds.map((hold, i) => releaseSettle(replicas[i], hold.claim, hold.orders.map((order) => order.requestId))));
  }
  const holder = await session();
  await holder.query("BEGIN");
  await holder.query("SELECT 1 FROM swap_orders ORDER BY request_id LIMIT 20 FOR UPDATE");
  const started = performance.now();
  const { orders } = await claimReady(replicas[0], 2000, RACE_NOW);
  const waited = performance.now() - started;
  await holder.query("ROLLBACK");
  assert.deepEqual(orders.map((order) => order.requestId), Array.from({ length: 20 }, (_, i) => `settle-${i + 20}`));
  assert.ok(waited < 2000, `waited ${Math.round(waited)} ms`);
});

test("two settle passes of two replicas that run at the same time look each dead order up once and give every count back once", options, async () => {
  const replicas = [poolDb(newPool()), poolDb(newPool())];
  const passes: (typeof import("./swap.ts"))[] = await Promise.all(["pass-1", "pass-2"].map((name) => import(`./swap.ts?replica=${name}`)));
  const admin = await session();
  await emptySwaps(admin);
  for (let i = 0; i < 30; i++) await pendingOrder(replicas[i % 2], `Pass-${i}`, `pass-${i}`);
  const looked: string[] = [];
  const deps = (db: Db, now: number) =>
    ({
      db,
      now: () => now,
      getBlockHeight: async () => 2000,
      isBlockhashValid: async () => ({ value: false, slot: 1 }),
      getSignatureStatus: async (signature: string) => {
        looked.push(signature);
        await new Promise((resolve) => setTimeout(resolve, 20));
        return { value: null, slot: 1 };
      },
    }) as unknown as SwapDeps;
  const first = passes[0].settleOrders(deps(replicas[0], RACE_NOW + 120000));
  for (let i = 0; i < 200 && looked.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  await Promise.all([first, passes[1].settleOrders(deps(replicas[1], RACE_NOW + 125000))]);
  assert.deepEqual([looked.length, new Set(looked).size], [30, 30]);
  assert.deepEqual((await admin.query("SELECT phase, counts, count(*)::int AS n FROM swap_orders GROUP BY 1, 2")).rows, [{ phase: "closed", counts: "refunded", n: 30 }]);
  assert.deepEqual((await admin.query("SELECT key, count FROM daily_counts")).rows, []);
});

test("many wallets that place orders on two replicas at the same time pass the cap of all wallets exactly", options, async () => {
  const replicas = [poolDb(newPool()), poolDb(newPool())];
  const admin = await session();
  await emptySwaps(admin);
  const caps = { dailyCap: 10, globalDailyCap: 25, maxOpenOrders: 2 };
  const placed = await Promise.all(Array.from({ length: 120 }, (_, i) => openPlacing(replicas[i % 2], `${i % 4 < 2 ? "Hot" : "hot"}-${i >> 1}`, RACE_NOW, caps)));
  assert.equal(placed.filter((outcome) => typeof outcome === "object").length, 25);
  assert.equal(placed.filter((outcome) => outcome === "cap-limit").length, 95);
  assert.equal(await countOf(admin, "swap:all"), 25);
  assert.deepEqual((await admin.query("SELECT sum(count)::int AS taken FROM daily_counts WHERE key <> 'swap:all'")).rows, [{ taken: 25 }]);
  assert.deepEqual((await admin.query("SELECT count(*)::int AS n FROM swap_orders")).rows, [{ n: 25 }]);
});

test("two sweeps and the next order of a wallet that find one old placing row at the same time give its counts back once", options, async () => {
  const replicas = [poolDb(newPool()), poolDb(newPool())];
  const admin = await session();
  await emptySwaps(admin);
  await pendingOrder(replicas[0], "Swept", "swept-1");
  await pendingOrder(replicas[0], "Swept", "swept-2");
  assert.ok(typeof (await openPlacing(replicas[0], "Swept", RACE_NOW, NO_CAPS)) === "object");
  const now = RACE_NOW + PLACING_TTL_MS;
  await whileHeld<unknown>("swap:Swept", [
    () => sweepPlacings(replicas[0], now),
    () => sweepPlacings(replicas[1], now),
    () => openPlacing(replicas[1], "Swept", now, { ...NO_CAPS, maxOpenOrders: 3 }),
  ]);
  assert.deepEqual([await countOf(admin, "swap:Swept"), await countOf(admin, "swap:all")], [3, 3]);
  assert.deepEqual((await admin.query("SELECT phase, count(*)::int AS n FROM swap_orders GROUP BY phase ORDER BY phase")).rows, [
    { phase: "pending", n: 2 },
    { phase: "placing", n: 1 },
  ]);
});

test("wallets that clear old placing rows of two days while settle passes sweep them never deadlock and give each count back once", options, async () => {
  const replicas = [poolDb(newPool()), poolDb(newPool())];
  const admin = await session();
  await emptySwaps(admin);
  const midnight = Date.parse(`${RACE_DAY}T00:00:00Z`);
  for (let i = 0; i < 40; i++) {
    for (const at of i % 2 ? [midnight - 1, midnight] : [midnight, midnight - 1]) await openPlacing(replicas[0], `Old-${i}`, at, NO_CAPS);
  }
  assert.equal(await countOf(admin, "swap:all"), 40);
  const now = midnight + PLACING_TTL_MS;
  const [placed] = await Promise.all([
    Promise.all(Array.from({ length: 40 }, (_, i) => openPlacing(replicas[(i >> 1) % 2], `Old-${i}`, now, { ...NO_CAPS, maxOpenOrders: 1 }))),
    ...replicas.map((db) => sweepPlacings(db, now)),
  ]);
  assert.equal(placed.filter((outcome) => typeof outcome === "object").length, 40);
  assert.deepEqual((await admin.query("SELECT day::text AS day, count(*)::int AS keys, sum(count)::int AS counts FROM daily_counts GROUP BY day")).rows, [
    { day: RACE_DAY, keys: 41, counts: 80 },
  ]);
  assert.equal(await countOf(admin, "swap:all"), 40);
});

/**
 * `apps/api/main.ts` in a child process that gets its SIGTERM event from the first line on stdin, because Windows ends a
 * child at a real signal without the event.
 */
const STOPPABLE_CHILD = `
process.stdin.once("data", () => process.emit("SIGTERM", "SIGTERM"));
await import("./apps/api/main.ts");
`;

test("on SIGTERM the API service releases the claim of an execute run that still waits for the RPC node", options, async () => {
  const admin = await session();
  await emptySwaps(admin);
  const rpc = createServer(() => {});
  rpc.listen(0, "127.0.0.1");
  await once(rpc, "listening");
  const feePayer = Keypair.generate();
  const user = Keypair.generate();
  const keys = [{ pubkey: user.publicKey, isSigner: true, isWritable: true }];
  const instruction = { programId: Keypair.generate().publicKey, keys, data: Buffer.from([1]) };
  const message = new TransactionMessage({ payerKey: feePayer.publicKey, recentBlockhash: bs58.encode(Buffer.alloc(32, 7)), instructions: [instruction] });
  const tx = new VersionedTransaction(message.compileToV0Message());
  tx.sign([feePayer, user]);
  const db = poolDb(newPool());
  const now = Date.now();
  const placing = await openPlacing(db, user.publicKey.toBase58(), now, NO_CAPS);
  assert.ok(typeof placing === "object");
  const stored = {
    requestId: "stopped-run",
    message: Buffer.from(tx.message.serialize()).toString("base64"),
    payerSignature: bs58.encode(tx.signatures[0]),
    blockhash: tx.message.recentBlockhash,
    lastValidBlockHeight: 1000,
    signedAt: now,
  };
  assert.equal(await storeOrder(db, placing.id, stored), "stored");
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  const child = spawn(process.execPath, ["--conditions=react-server", "--input-type=module", "-e", STOPPABLE_CHILD], {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    env: {
      ...process.env,
      NODE_ENV: "production",
      PORT: String(port),
      DATABASE_URL: url,
      SOLANA_RPC_URL: `http://127.0.0.1:${(rpc.address() as AddressInfo).port}`,
      FEE_PAYER_SECRET_KEY: bs58.encode(feePayer.secretKey),
    },
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const exited = once(child, "exit");
  const row = async () => (await admin.query("SELECT started, sent, claim IS NOT NULL AS claimed, claimed_until IS NOT NULL AS leased FROM swap_orders")).rows[0];
  const waitFor = async (done: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 200 && !(await done()); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(await done(), output);
  };
  try {
    await waitFor(() => output.includes("API listening"));
    const answer = fetch(`http://127.0.0.1:${port}/api/swap/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: stored.requestId, signedTransaction: Buffer.from(tx.serialize()).toString("base64") }),
    }).catch(() => undefined);
    await waitFor(async () => (await row()).claimed);
    child.stdin.write("stop\n");
    const [code] = await exited;
    await answer;
    assert.equal(code, 1, output);
    assert.deepEqual(await row(), { started: true, sent: false, claimed: false, leased: false });
  } finally {
    child.kill();
    rpc.closeAllConnections();
    rpc.close();
  }
});
