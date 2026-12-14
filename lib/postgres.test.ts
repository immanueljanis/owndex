import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { pgDayCounts } from "./counts.ts";
import { POOL_OPTIONS, STEP_LOCK_WAIT_MS, applySchemaSteps, poolDb } from "./db.ts";
import { pgRateWindows } from "./rate-limit.ts";
import { claimOrder, openPlacing, readOrder, storeOrder } from "./swap-orders.ts";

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
 * A pool with the options of production, with `max` clients.
 */
function newPool(max = 5): pg.Pool {
  const pool = new pg.Pool({ connectionString: url, ...POOL_OPTIONS, max });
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

after(async () => {
  await Promise.all(sessions.map((client) => client.end().catch(() => {})));
  await Promise.all(pools.map((pool) => pool.end()));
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
