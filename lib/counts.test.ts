import { test } from "node:test";
import assert from "node:assert/strict";
import { memoryDayCounts, type DayCounts } from "./counts.ts";

const DAY = "2026-12-14";
const NEXT_DAY = "2026-12-15";

const stores: { name: string; open(): Promise<DayCounts>; reopen?(): DayCounts }[] = [{ name: "memory", open: async () => memoryDayCounts() }];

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

  if (reopen) {
    test(`${name}: a new store on the same database sees the counts of the old one`, async () => {
      const store = await open();
      assert.equal(await takes(store, DAY, [["k", 3]], 2), 2);
      const restarted = reopen();
      assert.equal(await takes(restarted, DAY, [["k", 3]], 2), 1);
    });
  }
}
