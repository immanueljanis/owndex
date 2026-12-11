import { test } from "node:test";
import assert from "node:assert/strict";
import { AppError } from "./http.ts";
import type { BrandData, Version } from "./brand.ts";
import { USDC_MINT, type Quote } from "./jupiter.ts";
import { getBest, pickBest } from "./best.ts";

const MINT_A = "XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ";
const MINT_B = "e6G4pfFcrdKxJuZ4YXixRFfMbpMvgXG2Mjcus71ondo";
const MINT_C = "Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ";

type MintInfo = { decimals: number; uiMultiplier: number };

function version(mint: string, issuer: string, tradable = true): Version {
  return { coinId: `${issuer}-coin`, issuer, mint, decimals: null, priceUsd: null, reserveUsd: 50000, volume24hUsd: 0, tradable };
}

function quoteOf(outAmount: bigint): Quote {
  return { inAmount: 1n, outAmount, priceImpactPct: null, routeLabels: [] };
}

function fakeQuote(answers: Record<string, bigint | null | Error>) {
  const calls: { inputMint: string; outputMint: string; amount: bigint }[] = [];
  const impl = async (p: { inputMint: string; outputMint: string; amount: bigint }) => {
    calls.push(p);
    const answer = answers[p.outputMint] ?? null;
    if (answer instanceof Error) throw answer;
    return answer === null ? null : quoteOf(answer);
  };
  return { impl, calls };
}

function fakeMintInfo(infos: Record<string, MintInfo | Error>) {
  const calls: string[] = [];
  const impl = async (mint: string) => {
    calls.push(mint);
    const info = infos[mint];
    if (info === undefined || info instanceof Error) throw info ?? new AppError("UNKNOWN_MINT", "Address is not a token mint");
    return info;
  };
  return { impl, calls };
}

function isAppError(code: string) {
  return (err: unknown) => err instanceof AppError && err.code === code;
}

function near(actual: number | null, expected: number) {
  assert.ok(actual !== null && Math.abs(actual - expected) < 1e-9, `${actual} is not near ${expected}`);
}

test("pickBest uses the ui multiplier", async () => {
  const q = fakeQuote({ [MINT_A]: 1000000n, [MINT_B]: 1100000n });
  const info = fakeMintInfo({ [MINT_A]: { decimals: 6, uiMultiplier: 1.2 }, [MINT_B]: { decimals: 6, uiMultiplier: 1 } });
  const result = await pickBest([version(MINT_B, "Ondo"), version(MINT_A, "xStocks")], 100, 90, { quote: q.impl, getMintInfo: info.impl });
  assert.equal(result.best?.mint, MINT_A);
  assert.equal(result.best?.issuer, "xStocks");
  assert.equal(result.best?.coinId, "xStocks-coin");
  assert.equal(result.best?.outAmount, "1000000");
  near(result.best?.shares ?? null, 1.2);
  assert.deepEqual(result.others.map((p) => p.mint), [MINT_B]);
  near(result.others[0].shares, 1.1);
  assert.equal(result.usd, 100);
  assert.equal(result.attribution, "Data by CoinGecko");
});

test("pickBest computes saveUsd from the reference price", async () => {
  const q = fakeQuote({ [MINT_A]: 5200000n, [MINT_B]: 5100000n });
  const info = fakeMintInfo({ [MINT_A]: { decimals: 8, uiMultiplier: 1 }, [MINT_B]: { decimals: 8, uiMultiplier: 1 } });
  const result = await pickBest([version(MINT_A, "xStocks"), version(MINT_B, "Ondo")], 5, 96, { quote: q.impl, getMintInfo: info.impl });
  assert.equal(result.best?.mint, MINT_A);
  near(result.best?.shares ?? null, 0.052);
  near(result.saveUsd, 0.096);
  assert.equal(result.refPriceUsd, 96);
});

test("pickBest with one version has no saving", async () => {
  const q = fakeQuote({ [MINT_A]: 5200000n });
  const info = fakeMintInfo({ [MINT_A]: { decimals: 8, uiMultiplier: 1 } });
  const result = await pickBest([version(MINT_A, "xStocks")], 5, 96, { quote: q.impl, getMintInfo: info.impl });
  assert.equal(result.best?.mint, MINT_A);
  assert.deepEqual(result.others, []);
  assert.equal(result.saveUsd, null);
});

test("pickBest drops a version far from the reference price", async () => {
  const q = fakeQuote({ [MINT_A]: 5200000n, [MINT_B]: 500000n, [MINT_C]: 5000000000n });
  const info = fakeMintInfo({
    [MINT_A]: { decimals: 8, uiMultiplier: 1 },
    [MINT_B]: { decimals: 8, uiMultiplier: 1 },
    [MINT_C]: { decimals: 8, uiMultiplier: 1 },
  });
  const versions = [version(MINT_A, "xStocks"), version(MINT_B, "Ondo"), version(MINT_C, "Other")];
  const result = await pickBest(versions, 5, 96, { quote: q.impl, getMintInfo: info.impl });
  assert.equal(result.best?.mint, MINT_A);
  assert.deepEqual(result.others, []);
  assert.equal(result.saveUsd, null);
});

test("pickBest keeps a version within 20 percent of the reference price", async () => {
  const info = fakeMintInfo({ [MINT_A]: { decimals: 6, uiMultiplier: 1 } });
  const kept = [850000n, 1200000n];
  const dropped = [800000n, 1300000n];
  for (const outAmount of kept) {
    const result = await pickBest([version(MINT_A, "xStocks")], 100, 100, { quote: fakeQuote({ [MINT_A]: outAmount }).impl, getMintInfo: info.impl });
    assert.equal(result.best?.mint, MINT_A);
  }
  for (const outAmount of dropped) {
    const result = await pickBest([version(MINT_A, "xStocks")], 100, 100, { quote: fakeQuote({ [MINT_A]: outAmount }).impl, getMintInfo: info.impl });
    assert.equal(result.best, null);
  }
});

test("pickBest without a reference price keeps every version and has no saving", async () => {
  const q = fakeQuote({ [MINT_A]: 5200000n, [MINT_B]: 500000n });
  const info = fakeMintInfo({ [MINT_A]: { decimals: 8, uiMultiplier: 1 }, [MINT_B]: { decimals: 8, uiMultiplier: 1 } });
  const result = await pickBest([version(MINT_A, "xStocks"), version(MINT_B, "Ondo")], 5, null, { quote: q.impl, getMintInfo: info.impl });
  assert.equal(result.best?.mint, MINT_A);
  assert.deepEqual(result.others.map((p) => p.mint), [MINT_B]);
  assert.equal(result.saveUsd, null);
  assert.equal(result.refPriceUsd, null);
});

test("pickBest with no tradable version has no best and makes no call", async () => {
  const q = fakeQuote({ [MINT_A]: 5200000n });
  const info = fakeMintInfo({ [MINT_A]: { decimals: 8, uiMultiplier: 1 } });
  const result = await pickBest([version(MINT_A, "xStocks", false)], 5, 96, { quote: q.impl, getMintInfo: info.impl });
  assert.equal(result.best, null);
  assert.deepEqual(result.others, []);
  assert.equal(result.saveUsd, null);
  assert.equal(q.calls.length, 0);
  assert.equal(info.calls.length, 0);
  const empty = await pickBest([], 5, 96, { quote: q.impl, getMintInfo: info.impl });
  assert.equal(empty.best, null);
});

test("pickBest rejects an amount outside 1 to 10000 USD before any call", async () => {
  const q = fakeQuote({ [MINT_A]: 5200000n });
  const info = fakeMintInfo({ [MINT_A]: { decimals: 8, uiMultiplier: 1 } });
  const run = (usd: number) => pickBest([version(MINT_A, "xStocks")], usd, 96, { quote: q.impl, getMintInfo: info.impl });
  await assert.rejects(run(0.5), isAppError("AMOUNT_TOO_SMALL"));
  await assert.rejects(run(-3), isAppError("AMOUNT_TOO_SMALL"));
  await assert.rejects(run(10001), isAppError("INVALID_INPUT"));
  await assert.rejects(run(NaN), isAppError("INVALID_INPUT"));
  await assert.rejects(run(Infinity), isAppError("INVALID_INPUT"));
  await assert.rejects(run(-Infinity), isAppError("INVALID_INPUT"));
  assert.equal(q.calls.length, 0);
  assert.equal(info.calls.length, 0);
});

test("pickBest accepts 1 and 10000 USD and quotes raw USDC", async () => {
  const q = fakeQuote({ [MINT_A]: 5200000n });
  const info = fakeMintInfo({ [MINT_A]: { decimals: 8, uiMultiplier: 1 } });
  const deps = { quote: q.impl, getMintInfo: info.impl };
  for (const usd of [1, 12.34, 10000]) await pickBest([version(MINT_A, "xStocks")], usd, null, deps);
  assert.deepEqual(q.calls.map((c) => [c.inputMint, c.outputMint, c.amount]), [
    [USDC_MINT, MINT_A, 1000000n],
    [USDC_MINT, MINT_A, 12340000n],
    [USDC_MINT, MINT_A, 10000000000n],
  ]);
});

test("pickBest leaves out a version whose quote has no route, throws, or whose mint info throws", async () => {
  const q = fakeQuote({
    [MINT_A]: 5200000n,
    [MINT_B]: null,
    [MINT_C]: new AppError("UPSTREAM_ERROR", "Jupiter request failed (429)"),
    [USDC_MINT]: 1n,
  });
  const info = fakeMintInfo({ [MINT_A]: { decimals: 8, uiMultiplier: 1 } });
  const versions = [version(MINT_B, "Ondo"), version(MINT_C, "Other"), version(USDC_MINT, "Broken mint"), version(MINT_A, "xStocks")];
  const result = await pickBest(versions, 5, null, { quote: q.impl, getMintInfo: info.impl });
  assert.equal(result.best?.mint, MINT_A);
  assert.deepEqual(result.others, []);
  assert.deepEqual(q.calls.map((c) => c.outputMint), [MINT_B, MINT_C, USDC_MINT, MINT_A]);
  assert.deepEqual(info.calls, [USDC_MINT, MINT_A]);
});

test("pickBest quotes only tradable versions, one after another", async () => {
  let running = 0;
  let peak = 0;
  const quoted: string[] = [];
  const slowQuote = async (p: { inputMint: string; outputMint: string; amount: bigint }) => {
    running++;
    peak = Math.max(peak, running);
    quoted.push(p.outputMint);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running--;
    return quoteOf(5200000n);
  };
  const info = fakeMintInfo({ [MINT_A]: { decimals: 8, uiMultiplier: 1 }, [MINT_C]: { decimals: 8, uiMultiplier: 1 } });
  const versions = [version(MINT_A, "xStocks"), version(MINT_B, "Ondo", false), version(MINT_C, "Other")];
  await pickBest(versions, 5, null, { quote: slowQuote, getMintInfo: info.impl });
  assert.equal(peak, 1);
  assert.deepEqual(quoted, [MINT_A, MINT_C]);
});

function fakeBrand(versions: Version[]) {
  const calls: string[] = [];
  const impl = async (id: string) => {
    calls.push(id);
    return { versions, price: { usd: 96 } } as unknown as BrandData;
  };
  return { impl, calls };
}

test("getBest checks usd before it loads the brand, quotes or reads a mint", async () => {
  const brand = fakeBrand([version(MINT_A, "xStocks")]);
  const q = fakeQuote({ [MINT_A]: 5200000n });
  const info = fakeMintInfo({ [MINT_A]: { decimals: 8, uiMultiplier: 1 } });
  const deps = { getBrand: brand.impl, quote: q.impl, getMintInfo: info.impl };
  for (const usd of ["1e1", "0x10", "5.1234567", "", "-5", " 5", "05", "Infinity", "10001"]) {
    await assert.rejects(getBest("coca-cola", usd, deps), isAppError("INVALID_INPUT"), JSON.stringify(usd));
  }
  for (const usd of ["0", "0.5", "0.99"]) await assert.rejects(getBest("coca-cola", usd, deps), isAppError("AMOUNT_TOO_SMALL"), usd);
  assert.deepEqual(brand.calls, []);
  assert.equal(q.calls.length, 0);
  assert.equal(info.calls.length, 0);
});

test("getBest loads the brand and picks the best version for a valid usd text", async () => {
  const brand = fakeBrand([version(MINT_A, "xStocks"), version(MINT_B, "Ondo")]);
  const q = fakeQuote({ [MINT_A]: 5200000n, [MINT_B]: 5100000n });
  const info = fakeMintInfo({ [MINT_A]: { decimals: 8, uiMultiplier: 1 }, [MINT_B]: { decimals: 8, uiMultiplier: 1 } });
  const result = await getBest("coca-cola", "5", { getBrand: brand.impl, quote: q.impl, getMintInfo: info.impl });
  assert.deepEqual(brand.calls, ["coca-cola"]);
  assert.equal(result.usd, 5);
  assert.equal(result.best?.mint, MINT_A);
  assert.equal(result.refPriceUsd, 96);
  assert.deepEqual(q.calls.map((c) => c.amount), [5000000n, 5000000n]);
});

test("getBest passes the error of the brand load on", async () => {
  const failing = async () => {
    throw new AppError("NOT_FOUND", "Unknown brand");
  };
  const q = fakeQuote({});
  const info = fakeMintInfo({});
  await assert.rejects(getBest("nope", "5", { getBrand: failing, quote: q.impl, getMintInfo: info.impl }), isAppError("NOT_FOUND"));
  assert.equal(q.calls.length, 0);
});

test("pickBest and getBest answer BUSY when a quote hits the Jupiter quote budget, and never swallow it", async () => {
  const q = fakeQuote({ [MINT_A]: 5200000n, [MINT_B]: new AppError("BUSY", "Service is busy, try again later") });
  const info = fakeMintInfo({ [MINT_A]: { decimals: 8, uiMultiplier: 1 }, [MINT_B]: { decimals: 8, uiMultiplier: 1 } });
  const versions = [version(MINT_A, "xStocks"), version(MINT_B, "Ondo")];
  await assert.rejects(pickBest(versions, 5, 96, { quote: q.impl, getMintInfo: info.impl }), isAppError("BUSY"));
  const brand = fakeBrand(versions);
  await assert.rejects(getBest("coca-cola", "5", { getBrand: brand.impl, quote: q.impl, getMintInfo: info.impl }), isAppError("BUSY"));
});

test("pickBest still leaves out a version whose quote throws UPSTREAM_ERROR when another quote answers", async () => {
  const q = fakeQuote({ [MINT_A]: 5200000n, [MINT_B]: new AppError("UPSTREAM_ERROR", "Jupiter request failed (429)") });
  const info = fakeMintInfo({ [MINT_A]: { decimals: 8, uiMultiplier: 1 }, [MINT_B]: { decimals: 8, uiMultiplier: 1 } });
  const result = await pickBest([version(MINT_B, "Ondo"), version(MINT_A, "xStocks")], 5, 96, { quote: q.impl, getMintInfo: info.impl });
  assert.equal(result.best?.mint, MINT_A);
});
