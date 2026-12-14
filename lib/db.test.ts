import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import pg from "pg";
import { POOL_OPTIONS, database, poolDb } from "./db.ts";

test("the pool has a client-side query timeout, keep-alive and an idle-in-transaction limit", () => {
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
