import { after, test } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { createPgConfig } from "@electric-sql/pglite/node-postgres";
import pg from "pg";
import { EventEmitter } from "node:events";
import { POOL_OPTIONS, dayCounts, memoryDayCounts, pgDayCounts, poolDb, resetDayCounts, type DayCounts, type Db, type Sql } from "./counts.ts";

const DAY = "2026-12-14";
const NEXT_DAY = "2026-12-15";
const direct = new PGlite();
const pooled = new PGlite();
const pool = new pg.Pool(createPgConfig(pooled));

after(async () => {
  await pool.end();
  await direct.close();
  await pooled.close();
});

async function fresh(db: PGlite): Promise<void> {
  await db.exec("DROP TABLE IF EXISTS daily_counts");
}

const stores: { name: string; open(): Promise<DayCounts>; reopen?(): DayCounts }[] = [
  { name: "memory", open: async () => memoryDayCounts() },
  {
    name: "PostgreSQL on PGlite",
    open: async () => {
      await fresh(direct);
      return pgDayCounts(direct);
    },
    reopen: () => pgDayCounts(direct),
  },
  {
    name: "PostgreSQL on a pg.Pool",
    open: async () => {
      await fresh(pooled);
      return pgDayCounts(poolDb(pool));
    },
    reopen: () => pgDayCounts(poolDb(pool)),
  },
];

async function takes(store: DayCounts, day: string, limits: [string, number][], times: number): Promise<number> {
  let taken = 0;
  for (let i = 0; i < times; i++) if (await store.take(day, limits)) taken++;
  return taken;
}

for (const { name, open, reopen } of stores) {
  test(`${name}: take is all or nothing, so a full wallet key leaves the global key as it was`, async () => {
    for (const [first, second, third] of [
      ["swap:A", "swap:B", "swap:C"],
      ["swap:x", "swap:y", "swap:z"],
    ]) {
      const store = await open();
      assert.equal(await store.take(DAY, [[first, 1], ["swap:all", 2]]), true, first);
      assert.equal(await store.take(DAY, [[first, 1], ["swap:all", 2]]), false, first);
      assert.equal(await store.take(DAY, [[second, 1], ["swap:all", 2]]), true, second);
      assert.equal(await store.take(DAY, [[third, 1], ["swap:all", 2]]), false, third);
      assert.equal(await store.take(DAY, [[third, 1]]), true, third);
    }
  });

  test(`${name}: N+5 takes of one key with limit N give exactly N, one after the other and in parallel`, async () => {
    const store = await open();
    assert.equal(await takes(store, DAY, [["budget:serial", 10]], 15), 10);
    const parallel = await Promise.all(Array.from({ length: 15 }, () => store.take(DAY, [["budget:parallel", 10]])));
    assert.equal(parallel.filter(Boolean).length, 10);
    const pairs = await Promise.all(Array.from({ length: 15 }, (_, i) => store.take(DAY, [[`swap:w${i % 3}`, 4], ["swap:all", 10]])));
    assert.equal(pairs.filter(Boolean).length, 10);
  });

  test(`${name}: give back frees one unit and never goes below 0`, async () => {
    const store = await open();
    assert.equal(await takes(store, DAY, [["k", 2]], 3), 2);
    await store.giveBack(DAY, ["k"]);
    assert.equal(await takes(store, DAY, [["k", 2]], 2), 1);
    await store.giveBack(DAY, ["k", "never-taken"]);
    await store.giveBack(DAY, ["k"]);
    await store.giveBack(DAY, ["k"]);
    await store.giveBack(DAY, ["never-taken"]);
    assert.equal(await takes(store, DAY, [["k", 2]], 3), 2);
    assert.equal(await takes(store, DAY, [["never-taken", 1]], 2), 1);
    assert.equal(await store.take(DAY, [["zero", 1]]), true);
    await store.giveBack(DAY, ["zero"]);
    await store.giveBack(DAY, ["k", "zero"]);
    assert.equal(await store.take(DAY, [["k", 2]]), true);
  });

  test(`${name}: add counts past the limit, also for a key it has not seen`, async () => {
    const store = await open();
    assert.equal(await takes(store, DAY, [["k", 2]], 2), 2);
    await store.add(DAY, ["k", "new"]);
    await store.giveBack(DAY, ["k"]);
    assert.equal(await store.take(DAY, [["k", 2]]), false);
    await store.giveBack(DAY, ["k"]);
    assert.equal(await store.take(DAY, [["k", 2]]), true);
    assert.equal(await store.take(DAY, [["new", 1]]), false);
  });

  test(`${name}: a new UTC day starts at 0`, async () => {
    const store = await open();
    assert.equal(await takes(store, DAY, [["k", 1]], 2), 1);
    assert.equal(await takes(store, NEXT_DAY, [["k", 1]], 2), 1);
  });

  test(`${name}: a limit above the integer range works, and a limit below 1 refuses`, async () => {
    const store = await open();
    assert.equal(await store.take(DAY, [["k", 10_000_000_000]]), true);
    assert.equal(await store.take(DAY, [["k", 10_000_000_000], ["j", 10_000_000_000]]), true);
    assert.equal(await store.take(DAY, [["zero", 0]]), false);
    assert.equal(await store.take(DAY, [["half", 0.5]]), false);
    assert.equal(await store.take(DAY, [["ok", 1], ["zero", 0]]), false);
    assert.equal(await store.take(DAY, [["ok", 1]]), true);
  });

  if (reopen) {
    test(`${name}: a new store on the same database sees the counts of the old one`, async () => {
      const store = await open();
      assert.equal(await takes(store, DAY, [["k", 3]], 2), 2);
      const restarted = reopen();
      assert.equal(await takes(restarted, DAY, [["k", 3]], 2), 1);
    });
  }
}

test("the PostgreSQL store deletes a row when its give back reaches 0", async () => {
  await fresh(direct);
  const store = pgDayCounts(direct);
  const rows = async () => (await direct.query<{ key: string; count: number }>("SELECT key, count FROM daily_counts ORDER BY key")).rows;
  assert.equal(await store.take(DAY, [["swap:all", 9], ["swap:w", 9]]), true);
  assert.equal(await store.take(DAY, [["swap:all", 9]]), true);
  await store.giveBack(DAY, ["swap:all", "swap:w"]);
  assert.deepEqual(await rows(), [{ key: "swap:all", count: 1 }]);
  await store.giveBack(DAY, ["swap:all", "swap:w"]);
  assert.deepEqual(await rows(), []);
});

test("a one-key take is one statement with no transaction", async () => {
  const statements: string[] = [];
  const db: Db = {
    query: async (text) => {
      statements.push(text.split(" ")[0]);
      return { rows: [{ count: 1 }] };
    },
    transaction: async () => {
      throw new Error("no transaction expected");
    },
  };
  assert.equal(await pgDayCounts(db).take(DAY, [["budget:coingecko-day", 9]]), true);
  assert.deepEqual(statements, ["CREATE", "DELETE", "INSERT"]);
});

test("a failed take logs a fixed word for a pool timeout, a lost connection and a query timeout", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  for (const message of [
    "timeout exceeded when trying to connect",
    "Connection terminated due to connection timeout",
    "Connection terminated unexpectedly",
    "Client has encountered a connection error and is not queryable",
    "Query read timeout",
  ]) {
    const down: Db = { query: () => Promise.reject(new Error(message)), transaction: () => Promise.reject(new Error(message)) };
    await assert.rejects(pgDayCounts(down).take(DAY, [["k", 1]]), { code: "BUSY" });
  }
  assert.deepEqual(
    log.mock.calls.map((call) => call.arguments.join(" ")),
    [
      "counts: take failed (pool-timeout)",
      "counts: take failed (connect-timeout)",
      "counts: take failed (connection-lost)",
      "counts: take failed (connection-error)",
      "counts: take failed (query-timeout)",
    ],
  );
});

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
  assert.deepEqual(log.mock.calls.map((call) => call.arguments.join(" ")), ["counts: connection failed (connection-lost)"]);
});

/**
 * A database that records the key of each statement and answers like an empty table: the take statement returns a row.
 */
function recording(): { db: Db; keys: string[] } {
  const keys: string[] = [];
  const tx: Sql = {
    query: async (_text, params) => {
      keys.push(String(params?.[1]));
      return { rows: [{ count: 1 }] };
    },
  };
  return { db: { query: async () => ({ rows: [] }), transaction: (run) => run(tx) }, keys };
}

test("the PostgreSQL store touches keys in sorted order in take, give back and add", async () => {
  const { db, keys } = recording();
  const store = pgDayCounts(db);
  await store.take(DAY, [["swap:all", 9], ["swap:Wallet", 9], ["budget:ai", 9]]);
  await store.giveBack(DAY, ["swap:all", "swap:Wallet"]);
  await store.add(DAY, ["swap:b", "swap:B"]);
  assert.deepEqual(keys, ["budget:ai", "swap:Wallet", "swap:all", "swap:Wallet", "swap:all", "swap:B", "swap:b"]);
});

test("a PostgreSQL store whose database fails throws BUSY on take, and give back and add only log the error code", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const err = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), { code: "ECONNREFUSED" });
  const down: Db = {
    query: async () => {
      throw err;
    },
    transaction: async () => {
      throw err;
    },
  };
  const store = pgDayCounts(down);
  await assert.rejects(store.take(DAY, [["k", 1]]), { code: "BUSY", message: "Service is busy, try again later" });
  await store.giveBack(DAY, ["k"]);
  await store.add(DAY, ["k"]);
  assert.deepEqual(
    log.mock.calls.map((call) => call.arguments.join(" ")),
    ["counts: take failed (ECONNREFUSED)", "counts: give back failed (ECONNREFUSED)", "counts: add failed (ECONNREFUSED)"],
  );
});

test("a failed take inside the transaction rolls back and throws BUSY, and a failed table create runs again", async (t) => {
  t.mock.method(console, "error", () => {});
  await fresh(direct);
  let failCreate = true;
  let failTake = false;
  const flaky: Db = {
    query: (text, params) => (failCreate ? Promise.reject(new Error("down")) : direct.query(text, params)),
    transaction: (run) =>
      direct.transaction((tx) =>
        run({ query: (text, params) => (failTake && text.startsWith("INSERT") && params?.[1] === "z" ? Promise.reject(new Error("down")) : tx.query(text, params)) }),
      ),
  };
  const store = pgDayCounts(flaky);
  await assert.rejects(store.take(DAY, [["a", 1]]), { code: "BUSY" });
  failCreate = false;
  assert.equal(await store.take(DAY, [["a", 2]]), true);
  failTake = true;
  await assert.rejects(store.take(DAY, [["a", 2], ["z", 2]]), { code: "BUSY" });
  failTake = false;
  assert.equal(await store.take(DAY, [["a", 2]]), true);
  assert.equal(await store.take(DAY, [["a", 2]]), false);
});

test("a take that finds the table missing creates it again on the next call", async (t) => {
  t.mock.method(console, "error", () => {});
  await fresh(direct);
  const store = pgDayCounts(direct);
  assert.equal(await store.take(DAY, [["a", 9], ["b", 9]]), true);
  await direct.exec("DROP TABLE daily_counts");
  await assert.rejects(store.take(DAY, [["a", 9], ["b", 9]]), { code: "BUSY" });
  assert.equal(await store.take(DAY, [["a", 9], ["b", 9]]), true);
  assert.equal(await store.take(DAY, [["a", 1]]), false);
});

test("the PostgreSQL store deletes rows more than 2 days old, at most once per hour", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 14, 12) });
  await fresh(direct);
  const store = pgDayCounts(direct);
  const days = async () =>
    (await direct.query<{ day: string }>("SELECT to_char(day, 'YYYY-MM-DD') AS day FROM daily_counts ORDER BY day")).rows.map((row) => row.day);
  await store.take(DAY, [["k", 9]]);
  await direct.query("INSERT INTO daily_counts (day, key, count) VALUES ('2026-12-11', 'k', 1), ('2026-12-12', 'k', 1)");
  t.mock.timers.setTime(Date.UTC(2026, 11, 14, 12, 59, 59));
  await store.take(DAY, [["k", 9]]);
  assert.deepEqual(await days(), ["2026-12-11", "2026-12-12", DAY]);
  t.mock.timers.setTime(Date.UTC(2026, 11, 14, 13));
  await store.take(DAY, [["k", 9]]);
  assert.deepEqual(await days(), ["2026-12-12", DAY]);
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

test("dayCounts gives the memory store without DATABASE_URL outside production, and resetDayCounts empties it", async (t) => {
  withEnv(t, { DATABASE_URL: undefined, NODE_ENV: "test" });
  resetDayCounts();
  const store = dayCounts();
  assert.equal(dayCounts(), store);
  assert.equal(await store.take(DAY, [["k", 1]]), true);
  assert.equal(await dayCounts().take(DAY, [["k", 1]]), false);
  resetDayCounts();
  assert.equal(await dayCounts().take(DAY, [["k", 1]]), true);
});

test("dayCounts answers CONFIG_MISSING without DATABASE_URL in production", (t) => {
  withEnv(t, { DATABASE_URL: undefined, NODE_ENV: "production" });
  assert.throws(() => dayCounts(), { code: "CONFIG_MISSING", message: "Missing environment variable DATABASE_URL" });
});

test("dayCounts gives one PostgreSQL store for the process when DATABASE_URL is set, without a connection at that time", (t) => {
  withEnv(t, { DATABASE_URL: "postgres://owndex@127.0.0.1:1/owndex", NODE_ENV: "production" });
  const store = dayCounts();
  assert.equal(dayCounts(), store);
  assert.equal("size" in store, false);
});
