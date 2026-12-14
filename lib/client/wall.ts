import type { Holding, WalletView } from "../wallet.ts";
import type { Scan } from "./scans.ts";

/**
 * One brand on the wall. `id` is the brand id of `/app/b/<id>`, or null for a held stock that no brand matches.
 * `label` is the text under the logo. `name` feeds the logo lookup.
 * `shares` and `valueUsd` are set for an owned brand only, and each is null when the API could not tell.
 */
export type Tile = {
  id: string | null;
  symbol: string;
  name: string;
  label: string;
  owned: boolean;
  shares: number | null;
  valueUsd: number | null;
};

export type Wall = { tiles: Tile[]; ownedCount: number; totalUsd: number };

/**
 * Which screen the wall shows.
 * `empty` is signed out with nothing scanned, `signed-out` is signed out with scanned brands, `none-owned` is signed in with
 * nothing owned, and `grid` is signed in with at least one owned brand.
 */
export type WallKind = "empty" | "signed-out" | "none-owned" | "grid";

/** Removes the issuer label from a token name: `Tesla xStock` gives `Tesla`, `Starbucks (Ondo Tokenized Stock)` gives `Starbucks`. */
export function brandName(tokenName: string): string {
  return tokenName
    .trim()
    .replace(/\s*\([^)]*\)$/, "")
    .replace(/\s+(?:[xrb]Stock|Tokenized Stock|Token)$/i, "")
    .trim();
}

/**
 * The ticker of a held token without its issuer suffix, in capitals. The token name says which suffix to cut:
 * `TSLAX` of `Tesla xStock` gives `TSLA`, and `SBUXON` of `Starbucks (Ondo Tokenized Stock)` gives `SBUX`.
 */
export function tickerOf(tokenSymbol: string, tokenName: string): string {
  const upper = tokenSymbol.toUpperCase();
  const letter = /\s([xrb])Stock$/i.exec(tokenName.trim())?.[1]?.toUpperCase();
  if (letter && upper.length > 1 && upper.endsWith(letter)) return upper.slice(0, -1);
  if (/\(Ondo\b/i.test(tokenName) && upper.length > 2 && upper.endsWith("ON")) return upper.slice(0, -2);
  return upper;
}

function addNullable(a: number | null, b: number | null): number | null {
  return a === null ? b : b === null ? a : a + b;
}

function ownedTile(h: Holding): Tile {
  const name = brandName(h.name);
  return { id: h.rwaId, symbol: tickerOf(h.symbol, h.name), name, label: name, owned: true, shares: h.shares, valueUsd: h.valueUsd };
}

function seenTile(s: Scan): Tile {
  const brand = s.brand?.trim();
  const sameName = !brand || s.name.toLowerCase().includes(brand.toLowerCase());
  return {
    id: s.id,
    symbol: s.symbol.toUpperCase(),
    name: s.name,
    label: sameName ? s.name : `${brand} by ${s.name}`,
    owned: false,
    shares: null,
    valueUsd: null,
  };
}

/**
 * Merges the scan history and the holdings of the wallet into one tile per brand.
 * An owned tile comes first, by value with the largest first. A seen-only tile follows, newest scan first.
 * A holding matches a scan when its `rwaId` equals the scan id. A holding with no `rwaId` is its own tile.
 * Two holdings of one brand (two issuers) make one tile: shares are null if either is unknown, values add up.
 * `wallet` is null while signed out, so every tile is seen-only and `totalUsd` is 0.
 */
export function buildWall(scans: Scan[], wallet: Pick<WalletView, "holdings" | "totalUsd"> | null): Wall {
  const owned = new Map<string, Tile>();
  for (const h of wallet?.holdings ?? []) {
    const key = h.rwaId ?? `coin:${h.coinId}`;
    const prev = owned.get(key);
    const next = ownedTile(h);
    owned.set(
      key,
      prev
        ? {
            ...prev,
            shares: prev.shares === null || next.shares === null ? null : prev.shares + next.shares,
            valueUsd: addNullable(prev.valueUsd, next.valueUsd),
          }
        : next,
    );
  }
  const ownedTiles = [...owned.values()].sort((a, b) => (b.valueUsd ?? -1) - (a.valueUsd ?? -1));
  const seen = new Set<string>();
  const seenTiles: Tile[] = [];
  for (const s of scans) {
    if (owned.has(s.id) || seen.has(s.id)) continue;
    seen.add(s.id);
    seenTiles.push(seenTile(s));
  }
  return { tiles: [...ownedTiles, ...seenTiles], ownedCount: ownedTiles.length, totalUsd: wallet?.totalUsd ?? 0 };
}

/** Picks the screen of the wall from the sign-in state and the merged tiles. */
export function wallKind(signedIn: boolean, wall: Wall): WallKind {
  if (!signedIn) return wall.tiles.length ? "signed-out" : "empty";
  return wall.ownedCount ? "grid" : "none-owned";
}
