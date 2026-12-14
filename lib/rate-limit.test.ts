import { after, test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { createPgConfig } from "@electric-sql/pglite/node-postgres";
import pg from "pg";
import { AppError, toResponse } from "./http.ts";
import { dayCounts, resetDayCounts, utcDay } from "./counts.ts";
import { poolDb, type Db } from "./db.ts";
import { DAY_MS } from "./parse.ts";
import {
  clearRateLimits,
  clientIp,
  enforceBudget,
  enforceRateLimit,
  enforceUpstreamLimit,
  ipKey,
  memoryRateWindows,
  pgRateWindows,
  rateWindows,
  type RateWindows,
} from "./rate-limit.ts";

const direct = new PGlite();
const pooled = new PGlite();
const pool = new pg.Pool(createPgConfig(pooled));

after(async () => {
  await pool.end();
  await direct.close();
  await pooled.close();
});

async function fresh(db: PGlite): Promise<void> {
  await db.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
}

const stores: { name: string; open(): Promise<RateWindows>; reopen?(): RateWindows }[] = [
  { name: "memory", open: async () => memoryRateWindows() },
  {
    name: "PostgreSQL on PGlite",
    open: async () => {
      await fresh(direct);
      return pgRateWindows(direct);
    },
    reopen: () => pgRateWindows(direct),
  },
  {
    name: "PostgreSQL on a pg.Pool",
    open: async () => {
      await fresh(pooled);
      return pgRateWindows(poolDb(pool));
    },
    reopen: () => pgRateWindows(poolDb(pool)),
  },
];

function requestFrom(ip: string): Request {
  return new Request("http://x", { headers: { "x-forwarded-for": ip } });
}

function isRateLimited(err: unknown): boolean {
  return err instanceof AppError && err.code === "RATE_LIMITED" && err.message === "Too many requests" && toResponse(err).status === 429;
}

function isForbidden(err: unknown): boolean {
  return err instanceof AppError && err.code === "FORBIDDEN" && toResponse(err).status === 403;
}

function isBusy(err: unknown): boolean {
  return err instanceof AppError && err.code === "BUSY" && toResponse(err).status === 503;
}

function setAppOrigin(t: TestContext, value: string | undefined): void {
  const saved = process.env.APP_ORIGIN;
  t.after(() => {
    if (saved === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = saved;
  });
  if (value === undefined) delete process.env.APP_ORIGIN;
  else process.env.APP_ORIGIN = value;
}

const MIDDLE_OF_A_MINUTE = Date.UTC(2026, 11, 11, 12, 0, 30);

function freezeTime(t: TestContext, now = MIDDLE_OF_A_MINUTE): void {
  t.mock.timers.enable({ apis: ["Date"], now });
}

async function takes(store: RateWindows, key: string, limit: number, windowMs: number, times: number[]): Promise<boolean[]> {
  const results: boolean[] = [];
  for (const now of times) results.push(await store.take(key, limit, windowMs, now));
  return results;
}

for (const { name, open, reopen } of stores) {
  test(`${name}: take allows the limit and blocks the next call`, async () => {
    const store = await open();
    assert.deepEqual(await takes(store, "allow", 3, 1000, [100, 101, 102, 103]), [true, true, true, false]);
  });

  test(`${name}: take opens a new window at the end of the old one`, async () => {
    const store = await open();
    assert.deepEqual(await takes(store, "window", 1, 1000, [0, 999, 1000, 1500, 1999, 2000]), [true, false, true, false, false, true]);
  });

  test(`${name}: take keeps keys apart`, async () => {
    const store = await open();
    assert.deepEqual(await takes(store, "a", 1, 1000, [0, 1]), [true, false]);
    assert.deepEqual(await takes(store, "b", 1, 1000, [1]), [true]);
  });

  test(`${name}: N+5 parallel takes of one key with limit N give exactly N`, async () => {
    const store = await open();
    const taken = await Promise.all(Array.from({ length: 15 }, () => store.take("parallel", 10, 60000, 0)));
    assert.equal(taken.filter(Boolean).length, 10);
  });

  test(`${name}: a limit above the integer range works`, async () => {
    const store = await open();
    assert.deepEqual(await takes(store, "big", 10_000_000_000, 60000, [0, 1]), [true, true]);
  });

  if (reopen) {
    test(`${name}: two stores on one database share one window, as two replicas do`, async () => {
      const first = await open();
      const second = reopen();
      const results: boolean[] = [];
      for (let i = 0; i < 4; i++) results.push(await (i % 2 ? second : first).take("shared", 3, 60000, 1000 + i));
      assert.deepEqual(results, [true, true, true, false]);
      assert.equal(await second.take("shared", 3, 60000, 60999), false);
      assert.equal(await second.take("shared", 3, 60000, 61000), true);
    });

    test(`${name}: two replicas share the per-address limit and the minute budget`, async (t) => {
      setAppOrigin(t, undefined);
      freezeTime(t);
      const first = await open();
      const second = reopen();
      const req = requestFrom("10.20.0.1");
      await enforceRateLimit(req, "replicas", 3, 60000, first);
      await enforceRateLimit(req, "replicas", 3, 60000, second);
      await enforceRateLimit(req, "replicas", 3, 60000, first);
      await assert.rejects(enforceRateLimit(req, "replicas", 3, 60000, second), isRateLimited);
      await enforceBudget("replicas", 1, 60000, first);
      await assert.rejects(enforceBudget("replicas", 1, 60000, second), isBusy);
    });
  }

  test(`${name}: enforceRateLimit allows 120 calls per minute for one route and address, then throws RATE_LIMITED`, async (t) => {
    setAppOrigin(t, undefined);
    const store = await open();
    const req = requestFrom("10.1.1.1");
    for (let i = 0; i < 120; i++) await enforceRateLimit(req, "enforce-a", undefined, undefined, store);
    await assert.rejects(enforceRateLimit(req, "enforce-a", undefined, undefined, store), isRateLimited);
  });

  test(`${name}: enforceRateLimit counts all addresses of one IPv6 /64 together and spares another /64`, async (t) => {
    setAppOrigin(t, undefined);
    const store = await open();
    for (let i = 0; i < 5; i++) await enforceRateLimit(requestFrom(`2001:db8:aa:1:${i}::${i + 1}`), "v6-a", 5, undefined, store);
    await assert.rejects(enforceRateLimit(requestFrom("2001:db8:aa:1:ffff::9"), "v6-a", 5, undefined, store), isRateLimited);
    await assert.doesNotReject(enforceRateLimit(requestFrom("2001:db8:aa:2::1"), "v6-a", 5, undefined, store));
  });

  test(`${name}: enforceRateLimit keeps addresses and routes apart`, async (t) => {
    setAppOrigin(t, undefined);
    const store = await open();
    const first = requestFrom("10.2.2.2");
    for (let i = 0; i < 120; i++) await enforceRateLimit(first, "enforce-b", undefined, undefined, store);
    await assert.rejects(enforceRateLimit(first, "enforce-b", undefined, undefined, store), isRateLimited);
    await assert.doesNotReject(enforceRateLimit(requestFrom("10.3.3.3"), "enforce-b", undefined, undefined, store));
    await assert.doesNotReject(enforceRateLimit(first, "enforce-c", undefined, undefined, store));
  });

  test(`${name}: enforceRateLimit uses the given limit`, async (t) => {
    setAppOrigin(t, undefined);
    const store = await open();
    const req = requestFrom("10.9.9.9");
    await enforceRateLimit(req, "limit-a", 2, undefined, store);
    await enforceRateLimit(req, "limit-a", 2, undefined, store);
    await assert.rejects(enforceRateLimit(req, "limit-a", 2, undefined, store), isRateLimited);
  });

  test(`${name}: enforceRateLimit refuses a cross-site request before it spends the address limit`, async (t) => {
    setAppOrigin(t, undefined);
    const store = await open();
    const headers = { "x-forwarded-for": "10.8.8.8" };
    const foreign = new Request("http://x", { headers: { ...headers, "sec-fetch-site": "cross-site" } });
    for (let i = 0; i < 5; i++) await assert.rejects(enforceRateLimit(foreign, "cross-e", 2, undefined, store), isForbidden);
    await assert.doesNotReject(enforceRateLimit(new Request("http://x", { headers }), "cross-e", 2, undefined, store));
    await assert.doesNotReject(enforceRateLimit(new Request("http://x", { headers }), "cross-e", 2, undefined, store));
  });

  test(`${name}: enforceRateLimit uses the given window, which starts at the first call`, async (t) => {
    setAppOrigin(t, undefined);
    freezeTime(t, 0);
    const store = await open();
    const req = requestFrom("10.9.9.10");
    const hour = 3600000;
    await enforceRateLimit(req, "window-a", 1, hour, store);
    await assert.rejects(enforceRateLimit(req, "window-a", 1, hour, store), isRateLimited);
    t.mock.timers.setTime(61000);
    await assert.rejects(enforceRateLimit(req, "window-a", 1, hour, store), isRateLimited);
    t.mock.timers.setTime(hour);
    await assert.doesNotReject(enforceRateLimit(req, "window-a", 1, hour, store));
  });

  test(`${name}: enforceUpstreamLimit allows 30 calls a minute and 1000 a day per address, and a refused call spends no day unit`, async (t) => {
    setAppOrigin(t, undefined);
    freezeTime(t, 0);
    const store = await open();
    const req = requestFrom("10.10.10.10");
    for (let minute = 0; minute < 33; minute++) {
      t.mock.timers.setTime(minute * 60000);
      for (let call = 0; call < 30; call++) await assert.doesNotReject(enforceUpstreamLimit(req, store), `minute ${minute} call ${call}`);
      for (let call = 0; call < 5; call++) await assert.rejects(enforceUpstreamLimit(req, store), isRateLimited);
    }
    t.mock.timers.setTime(33 * 60000);
    for (let call = 0; call < 10; call++) await assert.doesNotReject(enforceUpstreamLimit(req, store), `last minute call ${call}`);
    await assert.rejects(enforceUpstreamLimit(req, store), isRateLimited);
    t.mock.timers.setTime(34 * 60000);
    await assert.rejects(enforceUpstreamLimit(req, store), isRateLimited);
    await assert.doesNotReject(enforceUpstreamLimit(requestFrom("10.10.10.11"), store));
    t.mock.timers.setTime(DAY_MS);
    await assert.doesNotReject(enforceUpstreamLimit(req, store));
  });

  test(`${name}: enforceUpstreamLimit refuses a cross-site request before it spends a unit`, async (t) => {
    setAppOrigin(t, undefined);
    const store = await open();
    const foreign = new Request("http://x", { headers: { "x-forwarded-for": "10.10.10.12", "sec-fetch-site": "cross-site" } });
    await assert.rejects(enforceUpstreamLimit(foreign, store), isForbidden);
    assert.equal(await store.take("upstream:10.10.10.12", 1, 60000, Date.now()), true);
    assert.equal(await store.take("upstream-day:10.10.10.12", 1, DAY_MS, Date.now()), true);
  });

  test(`${name}: enforceBudget throws BUSY after the cap and keeps budgets apart from each other and from route limits`, async (t) => {
    freezeTime(t);
    const store = await open();
    await enforceBudget("cap-a", 2, 60000, store);
    await enforceBudget("cap-a", 2, 60000, store);
    await assert.rejects(enforceBudget("cap-a", 2, 60000, store), isBusy);
    await assert.doesNotReject(enforceBudget("cap-c", 1, 60000, store));
    assert.equal(await store.take("cap-a:local", 1, 60000, Date.now()), true);
  });

  test(`${name}: enforceBudget resets a minute budget at the start of the next minute`, async (t) => {
    freezeTime(t, Date.UTC(2026, 11, 11, 12, 0, 59));
    const store = await open();
    await enforceBudget("minute", 1, 60000, store);
    await assert.rejects(enforceBudget("minute", 1, 60000, store), isBusy);
    t.mock.timers.setTime(Date.UTC(2026, 11, 11, 12, 1, 0));
    await assert.doesNotReject(enforceBudget("minute", 1, 60000, store));
    await assert.rejects(enforceBudget("minute", 1, 60000, store), isBusy);
  });
}

test("the memory store removes ended windows once it holds more than 10000 keys, and keeps live ones", async () => {
  const store = memoryRateWindows();
  await store.take("live", 1, 100000, 0);
  for (let i = 0; i < 10001; i++) await store.take(`flood-${i}`, 1, 1000, 0);
  assert.ok(store.size() > 10000);
  assert.equal(await store.take("fresh", 1, 1000, 5000), true);
  assert.equal(store.size(), 2);
  assert.equal(await store.take("fresh", 1, 1000, 5001), false);
  assert.equal(await store.take("live", 1, 100000, 5001), false);
});

test("without a database the limits count in one memory store of the process, and clearRateLimits empties it", async (t) => {
  setAppOrigin(t, undefined);
  clearRateLimits();
  const req = requestFrom("10.30.0.1");
  await enforceRateLimit(req, "process", 1);
  assert.equal(await rateWindows().take("process:10.30.0.1", 1, 60000, Date.now()), false);
  clearRateLimits();
  await assert.doesNotReject(enforceRateLimit(req, "process", 1));
});

test("the PostgreSQL table is UNLOGGED, and a check after the first is one statement with no transaction", async () => {
  await fresh(direct);
  const statements: string[] = [];
  let transactions = 0;
  const db: Db = {
    query: (text, params) => (statements.push(text.split(" ")[0]), direct.query(text, params)),
    transaction: (run) => (transactions++, direct.transaction(run)),
  };
  const store = pgRateWindows(db);
  assert.equal(await store.take("k", 9, 60000, 0), true);
  assert.deepEqual([statements, transactions], [["WITH", "INSERT"], 1]);
  statements.length = 0;
  assert.equal(await store.take("k", 9, 60000, 1), true);
  assert.deepEqual([statements, transactions], [["INSERT"], 1]);
  const [table] = (await direct.query<{ relpersistence: string }>("SELECT relpersistence FROM pg_class WHERE relname = 'rate_windows'")).rows;
  assert.equal(table.relpersistence, "u");
});

test("the PostgreSQL store deletes ended windows from the check path at most once per minute", async () => {
  await fresh(direct);
  const store = pgRateWindows(direct);
  const keys = async () => (await direct.query<{ key: string }>("SELECT key FROM rate_windows ORDER BY key")).rows.map((row) => row.key);
  await store.take("a", 9, 1000, 0);
  await store.take("b", 9, 120000, 1);
  await store.take("c", 9, 1000, 59999);
  assert.deepEqual(await keys(), ["a", "b", "c"]);
  await store.take("d", 9, 1000, 60000);
  assert.deepEqual(await keys(), ["b", "c", "d"]);
});

test("the PostgreSQL store deletes ended windows in batches of 1000 rows through the index on ends_at", async () => {
  await fresh(direct);
  const batches: string[] = [];
  const db: Db = {
    query: (text, params) => (text.startsWith("WITH ended") && batches.push(text), direct.query(text, params)),
    transaction: (run) => direct.transaction(run),
  };
  const store = pgRateWindows(db);
  assert.equal(await store.take("open", 9, 600000, 0), true);
  await direct.query("INSERT INTO rate_windows (key, ends_at, count) SELECT 'ended:' || n, 1000, 1 FROM generate_series(1, 2500) AS n");
  assert.equal(await store.take("open", 9, 600000, 60000), true);
  for (let i = 0; i < 100 && batches.length < 4; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(batches.length, 4);
  assert.deepEqual((await direct.query("SELECT key FROM rate_windows")).rows, [{ key: "open" }]);
  const [index] = (await direct.query<{ indexdef: string }>("SELECT indexdef FROM pg_indexes WHERE indexname = 'rate_windows_ends'")).rows;
  assert.match(index.indexdef, /ON public\.rate_windows USING btree \(ends_at\)/);
});

test("while PostgreSQL fails, a per-address limit counts in process memory with one log line per check, and a budget fails closed", async (t) => {
  setAppOrigin(t, undefined);
  clearRateLimits();
  const log = t.mock.method(console, "error", () => {});
  const err = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), { code: "ECONNREFUSED" });
  const down: Db = {
    query: () => Promise.reject(err),
    transaction: () => Promise.reject(err),
  };
  const store = pgRateWindows(down);
  await assert.rejects(store.take("k", 1, 60000, 0), isBusy);
  await assert.doesNotReject(enforceRateLimit(requestFrom("10.40.0.1"), "down", 1, 60000, store));
  await assert.rejects(enforceRateLimit(requestFrom("10.40.0.1"), "down", 1, 60000, store), isRateLimited);
  await assert.doesNotReject(enforceRateLimit(requestFrom("10.40.0.2"), "down", 1, 60000, store));
  await assert.doesNotReject(enforceUpstreamLimit(requestFrom("10.40.0.1"), store));
  await assert.rejects(enforceBudget("down", 1, 60000, store), isBusy);
  assert.deepEqual(log.mock.calls.map((call) => call.arguments.join(" ")), Array(7).fill("rate: take failed (ECONNREFUSED)"));
  clearRateLimits();
});

test("a per-address limit rethrows a store error that is not BUSY", async (t) => {
  setAppOrigin(t, undefined);
  const failing: RateWindows = { take: () => Promise.reject(new AppError("CONFIG_MISSING", "Missing environment variable DATABASE_URL")) };
  await assert.rejects(enforceRateLimit(requestFrom("10.40.0.3"), "down", 1, 60000, failing), { code: "CONFIG_MISSING" });
});

test("enforceBudget counts a day window in the day counts under budget:<name>, and every other window in the rate windows", async (t) => {
  freezeTime(t);
  resetDayCounts();
  const store = memoryRateWindows();
  const now = Date.now();
  await enforceBudget("stored", 1, DAY_MS, store);
  await assert.rejects(enforceBudget("stored", 1, DAY_MS, store), isBusy);
  assert.equal(store.size(), 0);
  assert.equal(await dayCounts().take(utcDay(now), [["budget:stored", 1]]), false);
  await enforceBudget("stored", 1, 60000, store);
  await enforceBudget("stored", 1, 2 * DAY_MS, store);
  assert.equal(store.size(), 2);
  assert.equal(await store.take(`budget:stored:60000:${Math.floor(now / 60000)}`, 1, 60000, now), false);
  assert.equal(await store.take(`budget:stored:${2 * DAY_MS}:${Math.floor(now / (2 * DAY_MS))}`, 1, 2 * DAY_MS, now), false);
  resetDayCounts();
});

test("enforceBudget resets a daily budget at UTC midnight", async (t) => {
  resetDayCounts();
  freezeTime(t, Date.UTC(2026, 11, 11, 23, 59, 59));
  await enforceBudget("daily", 1, DAY_MS);
  await assert.rejects(enforceBudget("daily", 1, DAY_MS), isBusy);
  t.mock.timers.setTime(Date.UTC(2026, 11, 12, 0, 0, 1));
  await assert.doesNotReject(enforceBudget("daily", 1, DAY_MS));
  await assert.rejects(enforceBudget("daily", 1, DAY_MS), isBusy);
});

test("enforceRateLimit rejects a cross-site browser request", async (t) => {
  setAppOrigin(t, undefined);
  const req = new Request("http://x", { headers: { "x-forwarded-for": "10.4.4.4", "sec-fetch-site": "cross-site" } });
  await assert.rejects(enforceRateLimit(req, "cross-a"), isForbidden);
});

test("enforceRateLimit rejects a foreign Origin when APP_ORIGIN is set", async (t) => {
  setAppOrigin(t, "https://owndex.app");
  for (const origin of ["https://evil.example", "null", "http://owndex.app", "https://owndex.app.evil.example", "not a url", ""]) {
    const req = new Request("http://x", { headers: { "x-forwarded-for": "10.5.5.5", origin } });
    await assert.rejects(enforceRateLimit(req, "cross-b"), isForbidden, origin);
  }
});

test("enforceRateLimit allows same-origin and header-less requests", async (t) => {
  setAppOrigin(t, "https://owndex.app");
  const same = new Request("http://x", {
    headers: { "x-forwarded-for": "10.6.6.6", "sec-fetch-site": "same-origin", origin: "https://owndex.app" },
  });
  const bare = new Request("http://x", { headers: { "x-forwarded-for": "10.6.6.7" } });
  await assert.doesNotReject(enforceRateLimit(same, "cross-c"));
  await assert.doesNotReject(enforceRateLimit(bare, "cross-c"));
});

test("enforceRateLimit compares origins by their parsed form", async (t) => {
  setAppOrigin(t, "https://Owndex.App/");
  for (const origin of ["https://owndex.app", "HTTPS://OWNDEX.APP", "https://owndex.app:443"]) {
    const req = new Request("http://x", { headers: { "x-forwarded-for": "10.6.6.8", origin } });
    await assert.doesNotReject(enforceRateLimit(req, "cross-f"), origin);
  }
});

test("enforceRateLimit refuses every browser Origin when APP_ORIGIN is not a valid origin", async (t) => {
  setAppOrigin(t, "owndex.app");
  const req = new Request("http://x", { headers: { "x-forwarded-for": "10.6.6.9", origin: "https://owndex.app" } });
  await assert.rejects(enforceRateLimit(req, "cross-g"), isForbidden);
  await assert.doesNotReject(enforceRateLimit(new Request("http://x", { headers: { "x-forwarded-for": "10.6.6.9" } }), "cross-g"));
});

test("enforceRateLimit does not check Origin when APP_ORIGIN is unset", async (t) => {
  setAppOrigin(t, undefined);
  const req = new Request("http://x", { headers: { "x-forwarded-for": "10.7.7.7", origin: "https://any.example" } });
  await assert.doesNotReject(enforceRateLimit(req, "cross-d"));
});

test("clientIp reads the last forwarded address added by the proxy", () => {
  const forwarded = new Request("http://x", { headers: { "x-forwarded-for": "1.2.3.4, 10.0.0.1" } });
  assert.equal(clientIp(forwarded), "10.0.0.1");
});

test("clientIp ignores a forged first entry", () => {
  const honest = new Request("http://x", { headers: { "x-forwarded-for": "10.0.0.1" } });
  const forged = new Request("http://x", { headers: { "x-forwarded-for": "6.6.6.6, 7.7.7.7, 10.0.0.1" } });
  assert.equal(clientIp(forged), clientIp(honest));
});

test("clientIp falls back to x-real-ip, then to local", () => {
  const real = new Request("http://x", { headers: { "x-real-ip": "9.9.9.9" } });
  const emptyForwarded = new Request("http://x", { headers: { "x-forwarded-for": "", "x-real-ip": "9.9.9.9" } });
  assert.equal(clientIp(real), "9.9.9.9");
  assert.equal(clientIp(emptyForwarded), "9.9.9.9");
  assert.equal(clientIp(new Request("http://x")), "local");
});

test("ipKey keeps an IPv4 address and any text that is not an address", () => {
  assert.equal(ipKey("203.0.113.9"), "203.0.113.9");
  assert.equal(ipKey("local"), "local");
  assert.equal(ipKey("not-an-address"), "not-an-address");
});

test("ipKey reduces an IPv6 address to its /64 prefix", () => {
  const key = ipKey("2001:db8:0:1:aaaa:bbbb:cccc:dddd");
  assert.equal(key, "2001:db8:0:1::/64");
  for (const sibling of ["2001:db8:0:1::1", "2001:DB8:0:1:0:0:0:2", "2001:db8:0:1:ffff:ffff:ffff:ffff", "2001:db8:0:1::"]) {
    assert.equal(ipKey(sibling), key, sibling);
  }
  for (const other of ["2001:db8:0:2::1", "2001:db8:1:1::1", "2001:db9:0:1::1", "fe80::1"]) {
    assert.notEqual(ipKey(other), key, other);
  }
  assert.equal(ipKey("::1"), "0:0:0:0::/64");
  assert.equal(ipKey("::"), "0:0:0:0::/64");
});

test("ipKey drops the zone and reads an IPv4 tail", () => {
  assert.equal(ipKey("fe80::1%eth0"), ipKey("fe80::2"));
  assert.equal(ipKey("64:ff9b::1.2.3.4"), ipKey("64:ff9b::5.6.7.8"));
  assert.equal(ipKey("64:ff9b::1.2.3.4"), "64:ff9b:0:0::/64");
});

test("ipKey gives an IPv4-mapped IPv6 address the key of its IPv4 address", () => {
  assert.equal(ipKey("::ffff:203.0.113.9"), "203.0.113.9");
  assert.equal(ipKey("::FFFF:203.0.113.9"), "203.0.113.9");
  assert.notEqual(ipKey("::ffff:203.0.113.9"), ipKey("::ffff:203.0.113.10"));
});

