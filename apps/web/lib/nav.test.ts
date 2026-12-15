import assert from "node:assert/strict";
import { test } from "node:test";
import { currentOf, tabOf } from "./nav.ts";

test("nav: the wallet page is Wallet and never My brands, though /app/wall is its prefix", () => {
  assert.equal(tabOf("/app/wallet"), "wallet");
  assert.equal(tabOf("/app/wallet/"), "wallet");
  assert.equal(tabOf("/app/wallet?from=wall"), "wallet");
  assert.equal(tabOf("/app/wall"), "wall");
  assert.equal(tabOf("/app/wall/"), "wall");
  assert.equal(tabOf("/app/wall#top"), "wall");
});

test("nav: a segment that only starts like a place is not that place", () => {
  assert.equal(tabOf("/app/wallpaper"), "scan");
  assert.equal(tabOf("/app/wallets"), "scan");
  assert.equal(tabOf("/app/b/wall"), "scan");
});

test("nav: the scan page, the find page and a brand page are Scan", () => {
  assert.equal(tabOf("/app"), "scan");
  assert.equal(tabOf("/app/"), "scan");
  assert.equal(tabOf("/app/find"), "scan");
  assert.equal(tabOf("/app/b/coca-cola-xstock"), "scan");
});

test("nav: the link of the page itself is the page, the link of its place on a deeper page is only current", () => {
  assert.equal(currentOf("/app", "scan"), "page");
  assert.equal(currentOf("/app/", "scan"), "page");
  assert.equal(currentOf("/app/find", "scan"), "true");
  assert.equal(currentOf("/app/b/apple-xstock", "scan"), "true");
  assert.equal(currentOf("/app/wall", "wall"), "page");
  assert.equal(currentOf("/app/wallet", "wallet"), "page");
  assert.equal(currentOf("/app/wallet?x=1", "wallet"), "page");
});

test("nav: the links of the other places are not current", () => {
  assert.equal(currentOf("/app/wallet", "wall"), undefined);
  assert.equal(currentOf("/app/wall", "wallet"), undefined);
  assert.equal(currentOf("/app/wall", "scan"), undefined);
  assert.equal(currentOf("/app/b/x", "wall"), undefined);
});
