import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { cached, clearCache } from "./cache.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => clearCache());

test("cached returns the stored value inside the ttl", async () => {
  let calls = 0;
  const load = async () => ++calls;
  const first = await cached("k", 1000, load);
  const second = await cached("k", 1000, load);
  assert.equal(first, 1);
  assert.equal(second, 1);
  assert.equal(calls, 1);
});

test("cached loads again after the ttl", async () => {
  let calls = 0;
  const load = async () => ++calls;
  await cached("k", 1, load);
  await sleep(5);
  const second = await cached("k", 1, load);
  assert.equal(second, 2);
  assert.equal(calls, 2);
});

test("cached shares one in-flight load", async () => {
  let calls = 0;
  const load = async () => {
    calls++;
    await sleep(5);
    return "v";
  };
  const results = await Promise.all([cached("k", 1000, load), cached("k", 1000, load)]);
  assert.deepEqual(results, ["v", "v"]);
  assert.equal(calls, 1);
});

test("cached does not keep a rejected load", async () => {
  await assert.rejects(
    cached("k", 1000, async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  const value = await cached("k", 1000, async () => "ok");
  assert.equal(value, "ok");
});

test("cached keeps keys apart", async () => {
  const a = await cached("a", 1000, async () => "A");
  const b = await cached("b", 1000, async () => "B");
  assert.equal(a, "A");
  assert.equal(b, "B");
});

test("cached takes the ttl from the loaded value when the ttl is a function", async () => {
  mock.timers.enable({ apis: ["Date"] });
  try {
    let calls = 0;
    const load = async () => ({ n: ++calls, short: calls === 1 });
    const ttlOf = (v: { short: boolean }) => (v.short ? 10 : 1000);
    assert.equal((await cached("k", ttlOf, load)).n, 1);
    mock.timers.tick(9);
    assert.equal((await cached("k", ttlOf, load)).n, 1);
    mock.timers.tick(2);
    assert.equal((await cached("k", ttlOf, load)).n, 2);
    mock.timers.tick(999);
    assert.equal((await cached("k", ttlOf, load)).n, 2);
    mock.timers.tick(2);
    assert.equal((await cached("k", ttlOf, load)).n, 3);
  } finally {
    mock.timers.reset();
  }
});

test("cached shares an in-flight load whose ttl is a function", async () => {
  let calls = 0;
  const load = async () => {
    calls++;
    await sleep(5);
    return "v";
  };
  const results = await Promise.all([cached("k", () => 1000, load), cached("k", () => 1000, load)]);
  assert.deepEqual(results, ["v", "v"]);
  assert.equal(calls, 1);
});
