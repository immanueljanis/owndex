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
  clientIp,
  enforceBudget,
  enforceRateLimit,
  enforceUpstreamLimit,
  ipKey,
  memoryRateWindows,
  pgRateWindows,
  rateLimit,
  rateLimitSize,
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

  }
}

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
  assert.deepEqual([statements, transactions], [["DELETE", "INSERT"], 1]);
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

test("a PostgreSQL store whose database fails throws BUSY and logs the error code only", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const err = Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), { code: "ECONNREFUSED" });
  const down: Db = {
    query: () => Promise.reject(err),
    transaction: () => Promise.reject(err),
  };
  await assert.rejects(pgRateWindows(down).take("k", 1, 60000, 0), { code: "BUSY", message: "Service is busy, try again later" });
  assert.deepEqual(log.mock.calls.map((call) => call.arguments.join(" ")), ["rate: take failed (ECONNREFUSED)"]);
});

test("a check that finds its table missing, as on a new empty database, runs the schema steps again on the next call", async (t) => {
  t.mock.method(console, "error", () => {});
  await fresh(direct);
  const store = pgRateWindows(direct);
  assert.equal(await store.take("k", 1, 60000, 0), true);
  await fresh(direct);
  await assert.rejects(store.take("k", 1, 60000, 1), { code: "BUSY" });
  assert.equal(await store.take("k", 1, 60000, 2), true);
  assert.equal(await store.take("k", 1, 60000, 3), false);
});

test("rateLimit allows the limit and blocks the next call", () => {
  const results = [0, 1, 2, 3].map((i) => rateLimit("allow", 3, 1000, 100 + i));
  assert.deepEqual(results, [true, true, true, false]);
});

test("rateLimit opens a new window after windowMs", () => {
  assert.equal(rateLimit("window", 1, 1000, 0), true);
  assert.equal(rateLimit("window", 1, 1000, 999), false);
  assert.equal(rateLimit("window", 1, 1000, 1000), true);
  assert.equal(rateLimit("window", 1, 1000, 1500), false);
});

test("rateLimit keeps keys apart", () => {
  assert.equal(rateLimit("a", 1, 1000, 0), true);
  assert.equal(rateLimit("a", 1, 1000, 1), false);
  assert.equal(rateLimit("b", 1, 1000, 1), true);
});

test("rateLimit removes expired keys once the map holds more than 10000", () => {
  for (let i = 0; i < 10001; i++) rateLimit(`flood-${i}`, 1, 1000, 0);
  assert.ok(rateLimitSize() > 10000);
  assert.equal(rateLimit("fresh", 1, 1000, 5000), true);
  assert.equal(rateLimitSize(), 1);
  assert.equal(rateLimit("fresh", 1, 1000, 5001), false);
});

test("rateLimit keeps live keys when it prunes", () => {
  rateLimit("live", 1, 100000, 0);
  for (let i = 0; i < 10001; i++) rateLimit(`stale-${i}`, 1, 1000, 0);
  rateLimit("trigger", 1, 1000, 5000);
  assert.equal(rateLimit("live", 1, 100000, 5001), false);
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

function requestFrom(ip: string): Request {
  return new Request("http://x", { headers: { "x-forwarded-for": ip } });
}

test("enforceRateLimit counts all addresses of one IPv6 /64 together and spares another /64", () => {
  const limit = 5;
  for (let i = 0; i < limit; i++) enforceRateLimit(requestFrom(`2001:db8:aa:1:${i}::${i + 1}`), "v6-a", limit);
  assert.throws(() => enforceRateLimit(requestFrom("2001:db8:aa:1:ffff::9"), "v6-a", limit), isRateLimited);
  assert.doesNotThrow(() => enforceRateLimit(requestFrom("2001:db8:aa:2::1"), "v6-a", limit));
});

function isRateLimited(err: unknown): boolean {
  return err instanceof AppError && err.code === "RATE_LIMITED" && err.message === "Too many requests";
}

test("enforceRateLimit allows 120 calls per minute for one route and address, then throws RATE_LIMITED", () => {
  const req = requestFrom("10.1.1.1");
  for (let i = 0; i < 120; i++) enforceRateLimit(req, "enforce-a");
  assert.throws(() => enforceRateLimit(req, "enforce-a"), isRateLimited);
});

test("enforceRateLimit keeps addresses and routes apart", () => {
  const first = requestFrom("10.2.2.2");
  for (let i = 0; i < 120; i++) enforceRateLimit(first, "enforce-b");
  assert.throws(() => enforceRateLimit(first, "enforce-b"), isRateLimited);
  assert.doesNotThrow(() => enforceRateLimit(requestFrom("10.3.3.3"), "enforce-b"));
  assert.doesNotThrow(() => enforceRateLimit(first, "enforce-c"));
});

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

function isForbidden(err: unknown): boolean {
  return err instanceof AppError && err.code === "FORBIDDEN" && toResponse(err).status === 403;
}

function isBusy(err: unknown): boolean {
  return err instanceof AppError && err.code === "BUSY" && toResponse(err).status === 503;
}

test("enforceRateLimit rejects a cross-site browser request", (t) => {
  setAppOrigin(t, undefined);
  const req = new Request("http://x", { headers: { "x-forwarded-for": "10.4.4.4", "sec-fetch-site": "cross-site" } });
  assert.throws(() => enforceRateLimit(req, "cross-a"), isForbidden);
});

test("enforceRateLimit rejects a foreign Origin when APP_ORIGIN is set", (t) => {
  setAppOrigin(t, "https://owndex.app");
  for (const origin of ["https://evil.example", "null", "http://owndex.app", "https://owndex.app.evil.example", "not a url", ""]) {
    const req = new Request("http://x", { headers: { "x-forwarded-for": "10.5.5.5", origin } });
    assert.throws(() => enforceRateLimit(req, "cross-b"), isForbidden, origin);
  }
});

test("enforceRateLimit allows same-origin and header-less requests", (t) => {
  setAppOrigin(t, "https://owndex.app");
  const same = new Request("http://x", {
    headers: { "x-forwarded-for": "10.6.6.6", "sec-fetch-site": "same-origin", origin: "https://owndex.app" },
  });
  const bare = new Request("http://x", { headers: { "x-forwarded-for": "10.6.6.7" } });
  assert.doesNotThrow(() => enforceRateLimit(same, "cross-c"));
  assert.doesNotThrow(() => enforceRateLimit(bare, "cross-c"));
});

test("enforceRateLimit compares origins by their parsed form", (t) => {
  setAppOrigin(t, "https://Owndex.App/");
  for (const origin of ["https://owndex.app", "HTTPS://OWNDEX.APP", "https://owndex.app:443"]) {
    const req = new Request("http://x", { headers: { "x-forwarded-for": "10.6.6.8", origin } });
    assert.doesNotThrow(() => enforceRateLimit(req, "cross-f"), origin);
  }
});

test("enforceRateLimit refuses every browser Origin when APP_ORIGIN is not a valid origin", (t) => {
  setAppOrigin(t, "owndex.app");
  const req = new Request("http://x", { headers: { "x-forwarded-for": "10.6.6.9", origin: "https://owndex.app" } });
  assert.throws(() => enforceRateLimit(req, "cross-g"), isForbidden);
  assert.doesNotThrow(() => enforceRateLimit(new Request("http://x", { headers: { "x-forwarded-for": "10.6.6.9" } }), "cross-g"));
});

test("enforceRateLimit does not check Origin when APP_ORIGIN is unset", (t) => {
  setAppOrigin(t, undefined);
  const req = new Request("http://x", { headers: { "x-forwarded-for": "10.7.7.7", origin: "https://any.example" } });
  assert.doesNotThrow(() => enforceRateLimit(req, "cross-d"));
});

test("enforceRateLimit refuses a cross-site request before it spends the address limit", (t) => {
  setAppOrigin(t, undefined);
  const headers = { "x-forwarded-for": "10.8.8.8" };
  const foreign = new Request("http://x", { headers: { ...headers, "sec-fetch-site": "cross-site" } });
  for (let i = 0; i < 130; i++) assert.throws(() => enforceRateLimit(foreign, "cross-e"), isForbidden);
  assert.doesNotThrow(() => enforceRateLimit(new Request("http://x", { headers }), "cross-e"));
});

test("enforceRateLimit uses the given limit", (t) => {
  setAppOrigin(t, undefined);
  const req = requestFrom("10.9.9.9");
  enforceRateLimit(req, "limit-a", 2);
  enforceRateLimit(req, "limit-a", 2);
  assert.throws(() => enforceRateLimit(req, "limit-a", 2), isRateLimited);
});

test("enforceRateLimit uses the given window", (t) => {
  setAppOrigin(t, undefined);
  freezeTime(t, 0);
  const req = requestFrom("10.9.9.10");
  const hour = 3600000;
  enforceRateLimit(req, "window-a", 1, hour);
  assert.throws(() => enforceRateLimit(req, "window-a", 1, hour), isRateLimited);
  t.mock.timers.setTime(61000);
  assert.throws(() => enforceRateLimit(req, "window-a", 1, hour), isRateLimited);
  t.mock.timers.setTime(hour);
  assert.doesNotThrow(() => enforceRateLimit(req, "window-a", 1, hour));
});

test("enforceUpstreamLimit allows 30 calls a minute and 1000 a day per address, and a refused call spends no day unit", (t) => {
  setAppOrigin(t, undefined);
  freezeTime(t, 0);
  const req = requestFrom("10.10.10.10");
  for (let minute = 0; minute < 33; minute++) {
    t.mock.timers.setTime(minute * 60000);
    for (let call = 0; call < 30; call++) assert.doesNotThrow(() => enforceUpstreamLimit(req), `minute ${minute} call ${call}`);
    for (let call = 0; call < 5; call++) assert.throws(() => enforceUpstreamLimit(req), isRateLimited);
  }
  t.mock.timers.setTime(33 * 60000);
  for (let call = 0; call < 10; call++) assert.doesNotThrow(() => enforceUpstreamLimit(req), `last minute call ${call}`);
  assert.throws(() => enforceUpstreamLimit(req), isRateLimited);
  t.mock.timers.setTime(34 * 60000);
  assert.throws(() => enforceUpstreamLimit(req), isRateLimited);
  assert.doesNotThrow(() => enforceUpstreamLimit(requestFrom("10.10.10.11")));
  t.mock.timers.setTime(DAY_MS);
  assert.doesNotThrow(() => enforceUpstreamLimit(req));
});

test("enforceUpstreamLimit refuses a cross-site request before it spends a unit", (t) => {
  setAppOrigin(t, undefined);
  const foreign = new Request("http://x", { headers: { "x-forwarded-for": "10.10.10.12", "sec-fetch-site": "cross-site" } });
  assert.throws(() => enforceUpstreamLimit(foreign), isForbidden);
  assert.equal(rateLimit("upstream:10.10.10.12", 1, 60000, Date.now()), true);
  assert.equal(rateLimit("upstream-day:10.10.10.12", 1, DAY_MS, Date.now()), true);
});

test("enforceBudget throws BUSY after the cap", async (t) => {
  freezeTime(t);
  await enforceBudget("cap-a", 2, 60000);
  await enforceBudget("cap-a", 2, 60000);
  await assert.rejects(enforceBudget("cap-a", 2, 60000), isBusy);
});

test("enforceBudget keeps budgets apart from each other and from route limits", async (t) => {
  freezeTime(t);
  await enforceBudget("cap-b", 1, 60000);
  await assert.rejects(enforceBudget("cap-b", 1, 60000), isBusy);
  await assert.doesNotReject(enforceBudget("cap-c", 1, 60000));
  assert.equal(rateLimit("cap-b:local", 1, 60000, Date.now()), true);
});

test("enforceBudget resets a daily budget at UTC midnight", async (t) => {
  const day = 86400000;
  freezeTime(t, Date.UTC(2026, 11, 11, 23, 59, 59));
  await enforceBudget("daily", 1, day);
  await assert.rejects(enforceBudget("daily", 1, day), isBusy);
  t.mock.timers.setTime(Date.UTC(2026, 11, 12, 0, 0, 1));
  await assert.doesNotReject(enforceBudget("daily", 1, day));
  await assert.rejects(enforceBudget("daily", 1, day), isBusy);
});

test("enforceBudget resets a minute budget at the start of the next minute", async (t) => {
  freezeTime(t, Date.UTC(2026, 11, 11, 12, 0, 59));
  await enforceBudget("minute", 1, 60000);
  await assert.rejects(enforceBudget("minute", 1, 60000), isBusy);
  t.mock.timers.setTime(Date.UTC(2026, 11, 11, 12, 1, 0));
  await assert.doesNotReject(enforceBudget("minute", 1, 60000));
});

test("enforceBudget counts a day budget in the day counts under budget:<name>, and a minute budget in process memory", async (t) => {
  freezeTime(t);
  resetDayCounts();
  const size = rateLimitSize();
  await enforceBudget("stored", 1, DAY_MS);
  await assert.rejects(enforceBudget("stored", 1, DAY_MS), isBusy);
  assert.equal(rateLimitSize(), size);
  assert.equal(await dayCounts().take(utcDay(Date.now()), [["budget:stored", 1]]), false);
  resetDayCounts();
  await assert.doesNotReject(enforceBudget("stored", 1, DAY_MS));
  await enforceBudget("stored", 1, 60000);
  assert.equal(rateLimitSize(), size + 1);
});
