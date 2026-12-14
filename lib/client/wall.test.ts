import assert from "node:assert/strict";
import { test } from "node:test";
import type { Holding } from "../wallet.ts";
import type { Scan } from "./scans.ts";
import { brandName, buildWall, tickerOf, wallKind } from "./wall.ts";

const scan = (id: string, name: string, symbol: string, brand: string | null = null, ts = 1): Scan => ({ id, name, symbol, brand, ts });

const holding = (over: Partial<Holding>): Holding => ({
  mint: "Xs" + (over.coinId ?? "m"),
  rwaId: null,
  coinId: "tesla-xstock",
  symbol: "TSLAx",
  name: "Tesla xStock",
  uiAmount: 1,
  rawAmount: "100000000",
  decimals: 8,
  shares: 1,
  valueUsd: 300,
  pnlUsd: null,
  ...over,
});

const KO = scan("coca-cola", "Coca-Cola", "ko", "Coca-Cola");
const AAPL = scan("apple", "Apple", "aapl");
const wallet = (holdings: Holding[]) => ({ holdings, totalUsd: holdings.reduce((a, h) => a + (h.valueUsd ?? 0), 0) });

test("signed out with no scans is the empty wall", () => {
  const wall = buildWall([], null);
  assert.deepEqual(wall, { tiles: [], ownedCount: 0, totalUsd: 0 });
  assert.equal(wallKind(false, wall), "empty");
});

test("signed out with scans shows seen-only tiles and no value", () => {
  const wall = buildWall([KO, AAPL], null);
  assert.equal(wallKind(false, wall), "signed-out");
  assert.equal(wall.ownedCount, 0);
  assert.equal(wall.totalUsd, 0);
  assert.deepEqual(wall.tiles.map((t) => [t.id, t.owned, t.valueUsd]), [["coca-cola", false, null], ["apple", false, null]]);
  assert.equal(wall.tiles[0].symbol, "KO");
});

test("signed in with nothing owned keeps the seen tiles", () => {
  const wall = buildWall([KO], wallet([]));
  assert.equal(wallKind(true, wall), "none-owned");
  assert.equal(wall.tiles.length, 1);
  assert.equal(wall.tiles[0].owned, false);
});

test("signed in with no scans and nothing owned has no tiles", () => {
  const wall = buildWall([], wallet([]));
  assert.equal(wallKind(true, wall), "none-owned");
  assert.equal(wall.tiles.length, 0);
});

test("a holding matches its scan by rwaId and shows once, as owned", () => {
  const wall = buildWall([KO, AAPL], wallet([holding({ rwaId: "coca-cola", symbol: "KOx", name: "Coca-Cola xStock", shares: 0.0519, valueUsd: 4 })]));
  assert.equal(wallKind(true, wall), "grid");
  assert.equal(wall.tiles.length, 2);
  assert.equal(wall.ownedCount, 1);
  assert.deepEqual(wall.tiles.map((t) => [t.id, t.owned]), [["coca-cola", true], ["apple", false]]);
  assert.equal(wall.tiles[0].shares, 0.0519);
  assert.equal(wall.tiles[0].symbol, "KO");
  assert.equal(wall.totalUsd, 4);
});

test("a held brand missing from the history still gets a tile", () => {
  const wall = buildWall([KO], wallet([holding({ rwaId: "tesla", valueUsd: 50 })]));
  assert.deepEqual(wall.tiles.map((t) => [t.id, t.label, t.owned]), [["tesla", "Tesla", true], ["coca-cola", "Coca-Cola", false]]);
  assert.equal(wall.ownedCount, 1);
});

test("a holding with a null rwaId shows by its name and has no id", () => {
  const wall = buildWall([], wallet([holding({ rwaId: null, coinId: "mystery-xstock", symbol: "MYSx", name: "Mystery xStock" })]));
  assert.equal(wall.tiles.length, 1);
  assert.equal(wall.tiles[0].id, null);
  assert.equal(wall.tiles[0].label, "Mystery");
  assert.equal(wall.tiles[0].symbol, "MYS");
  assert.equal(wallKind(true, wall), "grid");
});

test("owned tiles are sorted by value and come before seen tiles", () => {
  const wall = buildWall(
    [AAPL, KO],
    wallet([
      holding({ rwaId: "tesla", valueUsd: 10 }),
      holding({ rwaId: "nvidia", coinId: "nvidia-xstock", name: "NVIDIA xStock", symbol: "NVDAx", valueUsd: 90 }),
      holding({ rwaId: "unpriced", coinId: "u-xstock", name: "Unpriced xStock", valueUsd: null }),
    ]),
  );
  assert.deepEqual(wall.tiles.map((t) => t.id), ["nvidia", "tesla", "unpriced", "apple", "coca-cola"]);
});

test("two holdings of one brand make one tile", () => {
  const wall = buildWall([], wallet([
    holding({ rwaId: "tesla", coinId: "tesla-xstock", shares: 1, valueUsd: 300 }),
    holding({ rwaId: "tesla", coinId: "tesla-ondo", symbol: "TSLAon", name: "Tesla (Ondo Tokenized Stock)", shares: 0.5, valueUsd: 150 }),
  ]));
  assert.equal(wall.tiles.length, 1);
  assert.equal(wall.ownedCount, 1);
  assert.equal(wall.tiles[0].shares, 1.5);
  assert.equal(wall.tiles[0].valueUsd, 450);
});

test("merged holdings with an unknown share count keep shares null", () => {
  const wall = buildWall([], wallet([
    holding({ rwaId: "tesla", shares: null, valueUsd: 300 }),
    holding({ rwaId: "tesla", coinId: "tesla-ondo", shares: 0.5, valueUsd: null }),
  ]));
  assert.equal(wall.tiles[0].shares, null);
  assert.equal(wall.tiles[0].valueUsd, 300);
});

test("a repeated scan id makes one tile", () => {
  assert.equal(buildWall([KO, { ...KO, ts: 2 }], null).tiles.length, 1);
});

test("the label adds the company when the scanned brand is a different name", () => {
  const wall = buildWall([scan("meta", "Meta Platforms", "meta", "Instagram"), scan("apple", "Apple Inc", "aapl", "apple")], null);
  assert.deepEqual(wall.tiles.map((t) => t.label), ["Instagram by Meta Platforms", "Apple Inc"]);
});

test("brandName and tickerOf drop the issuer words", () => {
  assert.equal(brandName("3M xStock"), "3M");
  assert.equal(brandName("Starbucks (Ondo Tokenized Stock)"), "Starbucks");
  assert.equal(brandName("Coca-Cola"), "Coca-Cola");
  assert.equal(tickerOf("TSLAX", "Tesla xStock"), "TSLA");
  assert.equal(tickerOf("TSLAx", "Tesla xStock"), "TSLA");
  assert.equal(tickerOf("NFLXX", "Netflix xStock"), "NFLX");
  assert.equal(tickerOf("SBUXON", "Starbucks (Ondo Tokenized Stock)"), "SBUX");
  assert.equal(tickerOf("ko", "Coca-Cola"), "KO");
  assert.equal(tickerOf("X", "X xStock"), "X");
});
