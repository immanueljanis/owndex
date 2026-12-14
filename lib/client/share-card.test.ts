import assert from "node:assert/strict";
import { test } from "node:test";
import { shareBrands, shareHeadline } from "./share-card.ts";
import type { Tile } from "./wall.ts";

const ADDRESS = "7xKqVb3mF3m9TzQe1o2pLrWn8cYdUa4sHjKgBfE5N6iP";

const owned = (id: string, name: string, symbol: string, shares: number | null, valueUsd: number | null): Tile => ({
  id,
  symbol,
  name,
  label: name,
  owned: true,
  shares,
  valueUsd,
});
const seen = (id: string, name: string, symbol: string): Tile => ({ id, symbol, name, label: name, owned: false, shares: null, valueUsd: null });

test("the share card lists the owned brands in wall order, with name and logo slug only", () => {
  const tiles = [owned("coca-cola", "Coca-Cola", "KOx", 0.0536, 4.93), owned("nike", "Nike", "NKEx", 0.12, 9.1), seen("apple", "Apple", "AAPL")];
  assert.deepEqual(shareBrands(tiles), [
    { name: "Coca-Cola", slug: "cocacola" },
    { name: "Nike", slug: "nike" },
  ]);
});

test("the share card holds no amount, no value and no address", () => {
  const tiles = [owned("tesla", "Tesla", "TSLAx", 1.2345, 412.5), owned(ADDRESS, "Odd Co", "ODDx", null, 12.34)];
  const text = JSON.stringify(shareBrands(tiles));
  for (const brand of shareBrands(tiles)) assert.deepEqual(Object.keys(brand).sort(), ["name", "slug"]);
  for (const secret of ["1.2345", "412.5", "12.34", ADDRESS]) assert.ok(!text.includes(secret), secret);
});

test("with no owned brand the list is empty, so the share action is hidden", () => {
  assert.deepEqual(shareBrands([seen("apple", "Apple", "AAPL")]), []);
  assert.deepEqual(shareBrands([]), []);
});

test("the headline counts the owned brands", () => {
  assert.equal(shareHeadline(1), "I own a piece of 1 brand I use every day");
  assert.equal(shareHeadline(4), "I own a piece of 4 brands I use every day");
});
