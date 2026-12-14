import { after, test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PGlite } from "@electric-sql/pglite";
import { createPgConfig } from "@electric-sql/pglite/node-postgres";
import pg from "pg";
import { POOL_OPTIONS, SCHEMA_STEPS, applySchemaSteps, closeDb, database, poolDb, type Db } from "./db.ts";

const direct = new PGlite();
const pooled = new PGlite();
const pool = new pg.Pool(createPgConfig(pooled));

after(async () => {
  await pool.end();
  await direct.close();
  await pooled.close();
});

/**
 * Empties the database: drops the public schema with every table in it and makes it again.
 */
async function emptied(db: PGlite): Promise<void> {
  await db.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
}

const STEPS = ["CREATE TABLE marks (n integer NOT NULL)", "INSERT INTO marks VALUES (1)"];

async function marks(db: Db): Promise<number[]> {
  return ((await db.query("SELECT n FROM marks ORDER BY n")).rows as { n: number }[]).map((row) => row.n);
}

async function applied(db: Db): Promise<number[]> {
  return ((await db.query("SELECT id FROM schema_steps ORDER BY id")).rows as { id: number }[]).map((row) => row.id);
}

for (const [name, open] of [
  ["PGlite", async () => (await emptied(direct), direct as Db)],
  ["a pg.Pool over PGlite", async () => (await emptied(pooled), poolDb(pool))],
] as const) {
  test(`${name}: applySchemaSteps applies each step once, in order, and records it`, async () => {
    const db = await open();
    await applySchemaSteps(db, STEPS);
    await applySchemaSteps(db, STEPS);
    assert.deepEqual(await marks(db), [1]);
    assert.deepEqual(await applied(db), [1, 2]);
    await applySchemaSteps(db, [...STEPS, "INSERT INTO marks VALUES (3)"]);
    assert.deepEqual(await marks(db), [1, 3]);
    assert.deepEqual(await applied(db), [1, 2, 3]);
  });

  test(`${name}: two runners in parallel apply each step once`, async () => {
    const db = await open();
    await Promise.all([applySchemaSteps(db, STEPS), applySchemaSteps(db, STEPS), applySchemaSteps(db, STEPS)]);
    assert.deepEqual(await marks(db), [1]);
    assert.deepEqual(await applied(db), [1, 2]);
  });

  test(`${name}: a failed step rolls back the whole run, and the next run applies every step`, async () => {
    const db = await open();
    await assert.rejects(applySchemaSteps(db, [...STEPS, "INSERT INTO missing VALUES (1)"]), { code: "42P01" });
    assert.equal(((await db.query("SELECT to_regclass('marks') AS t")).rows[0] as { t: unknown }).t, null);
    await applySchemaSteps(db, STEPS);
    assert.deepEqual(await marks(db), [1]);
  });

  test(`${name}: the schema steps run again without an error and keep the data on a database that lost schema_steps`, async () => {
    const db = await open();
    await applySchemaSteps(db);
    await db.query("INSERT INTO daily_counts (day, key, count) VALUES ('2026-12-14', 'kept', 3)");
    await db.query("DROP TABLE schema_steps");
    await applySchemaSteps(db);
    assert.deepEqual(await applied(db), SCHEMA_STEPS.map((_, i) => i + 1));
    assert.deepEqual((await db.query("SELECT key, count FROM daily_counts")).rows, [{ key: "kept", count: 3 }]);
  });
}

test("a start with every step applied takes the lock and reads the steps, with no CREATE", async () => {
  await emptied(direct);
  await applySchemaSteps(direct, STEPS);
  const statements: string[] = [];
  const recorded: Db = {
    query: (text, params) => (statements.push(text), direct.query(text, params)),
    transaction: (run) => direct.transaction((tx) => run({ query: (text, params) => (statements.push(text), tx.query(text, params)) })),
  };
  await applySchemaSteps(recorded, STEPS);
  assert.deepEqual(statements.slice(0, 3), ["SET LOCAL statement_timeout = 0", "SET LOCAL lock_timeout = 10000", "SELECT pg_advisory_xact_lock($1)"]);
  assert.equal(statements.filter((text) => /CREATE|INSERT/.test(text)).length, 0, statements.join("; "));
});

test("the pool has 10 clients, a client-side query timeout, keep-alive and an idle-in-transaction limit", () => {
  assert.equal(POOL_OPTIONS.max, 10);
  assert.equal(POOL_OPTIONS.query_timeout, 5000);
  assert.equal(POOL_OPTIONS.statement_timeout, 5000);
  assert.equal(POOL_OPTIONS.keepAlive, true);
  assert.equal(POOL_OPTIONS.idle_in_transaction_session_timeout, 5000);
  assert.equal(POOL_OPTIONS.connectionTimeoutMillis, 5000);
});

test("poolDb logs an error of a checked-out client, destroys it and removes its listener on release", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const released: unknown[] = [];
  const lost = new Error("Connection terminated unexpectedly");
  const client = Object.assign(new EventEmitter(), {
    query: async () => ({ rows: [] }),
    release: (err?: unknown) => released.push(err),
  });
  const db = poolDb({ connect: async () => client } as unknown as pg.Pool);
  await db.transaction(async () => {
    client.emit("error", lost);
  });
  assert.equal(client.listenerCount("error"), 0);
  assert.deepEqual(released, [lost]);
  assert.deepEqual(log.mock.calls.map((call) => call.arguments.join(" ")), ["db: connection failed (connection-lost)"]);
});

test("poolDb destroys a client whose ROLLBACK fails and rethrows the first error", async () => {
  const released: unknown[] = [];
  const rollbackError = new Error("rollback failed");
  const client = Object.assign(new EventEmitter(), {
    query: async (text: string) => {
      if (text === "ROLLBACK") throw rollbackError;
      return { rows: [] };
    },
    release: (err?: unknown) => released.push(err),
  });
  const db = poolDb({ connect: async () => client } as unknown as pg.Pool);
  const first = new Error("statement failed");
  await assert.rejects(
    db.transaction(async () => {
      throw first;
    }),
    first,
  );
  assert.equal(await db.transaction(async () => "done"), "done");
  assert.deepEqual(released, [rollbackError, undefined]);
});

/**
 * Sets the variables for one test and puts the old values back after it.
 */
function withEnv(t: { after(fn: () => void): void }, values: Record<string, string | undefined>): void {
  const saved = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

test("database gives no database without DATABASE_URL outside production", (t) => {
  withEnv(t, { DATABASE_URL: undefined, NODE_ENV: "test" });
  assert.equal(database(), undefined);
});

test("database answers CONFIG_MISSING without DATABASE_URL in production", (t) => {
  withEnv(t, { DATABASE_URL: undefined, NODE_ENV: "production" });
  assert.throws(() => database(), { code: "CONFIG_MISSING", message: "Missing environment variable DATABASE_URL" });
});

test("database gives one Db for the process when DATABASE_URL is set, without a connection at that time", (t) => {
  withEnv(t, { DATABASE_URL: "postgres://owndex@127.0.0.1:1/owndex", NODE_ENV: "production" });
  const db = database();
  assert.ok(db);
  assert.equal(database(), db);
});

test("closeDb ends the pool of database() once, a call with no pool does nothing, and the next database() makes a new pool", async (t) => {
  withEnv(t, { DATABASE_URL: "postgres://owndex@127.0.0.1:1/owndex", NODE_ENV: "production" });
  await closeDb();
  await closeDb();
  const db = database();
  assert.ok(db);
  await closeDb();
  await closeDb();
  await assert.rejects(db.query("SELECT 1"), { message: "Cannot use a pool after calling end on the pool" });
  const next = database();
  assert.ok(next);
  assert.notEqual(next, db);
  await closeDb();
});
