import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { AppError } from "./http.ts";
import { clearCache } from "./cache.ts";
import type { Fetch } from "./cg.ts";
import {
  getBalance,
  getBlockHeight,
  getMintInfo,
  getSignatureStatus,
  isBlockhashValid,
  isValidAddress,
  loadFeePayer,
  rpc,
  simulateAccounts,
} from "./solana.ts";

const KOX_MINT = "XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";
const RPC_SECRET = "rpc-secret-key-123";
const mintFixture = JSON.parse(readFileSync(new URL("./__fixtures__/mint-kox.json", import.meta.url), "utf8"));
const kox = mintFixture.result.value.data.parsed.info;
const scaled = kox.extensions.find((e: any) => e.extension === "scaledUiAmountConfig").state;
const effectiveMs = scaled.newMultiplierEffectiveTimestamp * 1000;

const savedEnv = {
  SOLANA_RPC_URL: process.env.SOLANA_RPC_URL,
  FEE_PAYER_SECRET_KEY: process.env.FEE_PAYER_SECRET_KEY,
};

beforeEach(() => {
  delete process.env.SOLANA_RPC_URL;
  delete process.env.FEE_PAYER_SECRET_KEY;
  clearCache();
});

after(() => {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function fakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const impl: Fetch = async (input, init) => {
    calls.push({ url: String(input), init });
    return handler(String(input), init);
  };
  return { impl, calls };
}

function isAppError(code: string, message: RegExp) {
  return (err: unknown) => err instanceof AppError && err.code === code && message.test(err.message);
}

function accountReply(info: unknown) {
  return Response.json({
    jsonrpc: "2.0",
    id: 1,
    result: { context: { slot: 1 }, value: { data: { parsed: { info, type: "mint" }, program: "spl-token-2022" } } },
  });
}

test("rpc posts a JSON-RPC request to the default url and returns the result", async () => {
  const { impl, calls } = fakeFetch(() => Response.json({ jsonrpc: "2.0", id: 1, result: 42 }));
  assert.equal(await rpc<number>("getBlockHeight", [{ commitment: "finalized" }], { fetch: impl }), 42);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, DEFAULT_RPC);
  assert.equal(calls[0].init?.method, "POST");
  assert.equal((calls[0].init?.headers as Record<string, string>)["content-type"], "application/json");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    jsonrpc: "2.0",
    id: 1,
    method: "getBlockHeight",
    params: [{ commitment: "finalized" }],
  });
});

test("rpc uses SOLANA_RPC_URL and falls back to the default when it is empty", async () => {
  const { impl, calls } = fakeFetch(() => Response.json({ jsonrpc: "2.0", id: 1, result: 1 }));
  process.env.SOLANA_RPC_URL = `https://rpc.example.test/?api-key=${RPC_SECRET}`;
  await rpc("getSlot", [], { fetch: impl });
  assert.equal(calls[0].url, `https://rpc.example.test/?api-key=${RPC_SECRET}`);
  process.env.SOLANA_RPC_URL = "";
  await rpc("getSlot", [], { fetch: impl });
  assert.equal(calls[1].url, DEFAULT_RPC);
});

test("rpc maps http errors, JSON-RPC errors, bad bodies and network failures to UPSTREAM_ERROR without the url", async () => {
  process.env.SOLANA_RPC_URL = `https://rpc.example.test/?api-key=${RPC_SECRET}`;
  const cases: Fetch[] = [
    async () => new Response("[API Gateway] secret upstream text", { status: 429 }),
    async () => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: "secret upstream text" } }),
    async () => new Response("<html>gateway</html>", { status: 200 }),
    async () => Response.json({ jsonrpc: "2.0", id: 1 }),
    async () => {
      throw new TypeError(`connect ECONNREFUSED ${RPC_SECRET}`);
    },
  ];
  for (const impl of cases) {
    await assert.rejects(rpc("getSlot", [], { fetch: impl }), (err) => {
      assert.ok(isAppError("UPSTREAM_ERROR", /Solana RPC/)(err));
      assert.doesNotMatch((err as Error).message, new RegExp(`secret upstream text|${RPC_SECRET}|rpc\\.example\\.test|ECONNREFUSED`));
      return true;
    });
  }
});

test("getMintInfo reads decimals and the scaled ui multiplier", async () => {
  const { impl, calls } = fakeFetch(() => Response.json(mintFixture));
  const info = await getMintInfo(KOX_MINT, { fetch: impl, now: () => effectiveMs - 1 });
  assert.deepEqual(info, { decimals: 8, uiMultiplier: Number(scaled.multiplier) });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)).params, [KOX_MINT, { encoding: "jsonParsed" }]);
  assert.equal(JSON.parse(String(calls[0].init?.body)).method, "getAccountInfo");
});

test("getMintInfo uses newMultiplier after its effective time", async () => {
  const { impl } = fakeFetch(() =>
    accountReply({
      decimals: 8,
      extensions: [
        {
          extension: "scaledUiAmountConfig",
          state: { multiplier: "1.5", newMultiplier: "2.25", newMultiplierEffectiveTimestamp: 1_800_000_000 },
        },
      ],
    }),
  );
  assert.equal((await getMintInfo(KOX_MINT, { fetch: impl, now: () => 1_800_000_000_000 })).uiMultiplier, 2.25);
  clearCache();
  assert.equal((await getMintInfo(KOX_MINT, { fetch: impl, now: () => 1_800_000_000_000 - 1 })).uiMultiplier, 1.5);
});

test("getMintInfo returns multiplier 1 for a mint without scaledUiAmountConfig", async () => {
  const { impl } = fakeFetch(() => accountReply({ decimals: 6, extensions: [{ extension: "metadataPointer", state: {} }] }));
  assert.deepEqual(await getMintInfo(USDC_MINT, { fetch: impl }), { decimals: 6, uiMultiplier: 1 });
  clearCache();
  const plain = fakeFetch(() => accountReply({ decimals: 6 }));
  assert.deepEqual(await getMintInfo(USDC_MINT, { fetch: plain.impl }), { decimals: 6, uiMultiplier: 1 });
});

test("getMintInfo caches the account for 1 hour but applies the multiplier switch by now()", async () => {
  const { impl, calls } = fakeFetch(() => Response.json(mintFixture));
  const before = await getMintInfo(KOX_MINT, { fetch: impl, now: () => effectiveMs - 1 });
  const after = await getMintInfo(KOX_MINT, { fetch: impl, now: () => effectiveMs });
  assert.equal(calls.length, 1);
  assert.equal(before.uiMultiplier, Number(scaled.multiplier));
  assert.equal(after.uiMultiplier, Number(scaled.newMultiplier));
});

test("getMintInfo rejects an invalid address without a request, and an account that is not a mint", async () => {
  const { impl, calls } = fakeFetch(() => Response.json({ jsonrpc: "2.0", id: 1, result: { value: null } }));
  await assert.rejects(getMintInfo("abc", { fetch: impl }), isAppError("INVALID_INPUT", /address/));
  assert.equal(calls.length, 0);
  await assert.rejects(getMintInfo(KOX_MINT, { fetch: impl }), isAppError("UNKNOWN_MINT", /mint/));

  const tokenAccount = fakeFetch(() =>
    Response.json({
      jsonrpc: "2.0",
      id: 1,
      result: { value: { data: { parsed: { info: { owner: KOX_MINT }, type: "account" }, program: "spl-token" } } },
    }),
  );
  clearCache();
  await assert.rejects(getMintInfo(KOX_MINT, { fetch: tokenAccount.impl }), isAppError("UNKNOWN_MINT", /mint/));
});

test("isValidAddress accepts a mint and rejects junk", () => {
  assert.equal(isValidAddress(KOX_MINT), true);
  assert.equal(isValidAddress(USDC_MINT), true);
  assert.equal(isValidAddress("11111111111111111111111111111111"), true);
  assert.equal(isValidAddress(Keypair.generate().publicKey.toBase58()), true);
  assert.equal(isValidAddress("abc"), false);
  assert.equal(isValidAddress(""), false);
  assert.equal(isValidAddress("0OIl".repeat(11)), false);
  assert.equal(isValidAddress(`${KOX_MINT}1`), false);
  assert.equal(isValidAddress("1".repeat(1000)), false);
  assert.equal(isValidAddress(bs58.encode(new Uint8Array(31).fill(7))), false);
  assert.equal(isValidAddress(bs58.encode(new Uint8Array(33).fill(7))), false);
});

test("loadFeePayer reads base58 and JSON array secrets", () => {
  const generated = Keypair.generate();
  process.env.FEE_PAYER_SECRET_KEY = bs58.encode(generated.secretKey);
  assert.equal(loadFeePayer().publicKey.toBase58(), generated.publicKey.toBase58());
  process.env.FEE_PAYER_SECRET_KEY = JSON.stringify(Array.from(generated.secretKey));
  assert.equal(loadFeePayer().publicKey.toBase58(), generated.publicKey.toBase58());
  process.env.FEE_PAYER_SECRET_KEY = `  ${JSON.stringify(Array.from(generated.secretKey))}\n`;
  assert.equal(loadFeePayer().publicKey.toBase58(), generated.publicKey.toBase58());
});

test("loadFeePayer throws CONFIG_MISSING when the secret is unset", () => {
  assert.throws(() => loadFeePayer(), isAppError("CONFIG_MISSING", /FEE_PAYER_SECRET_KEY/));
});

test("loadFeePayer throws CONFIG_MISSING for a malformed secret and never echoes it", () => {
  const generated = Keypair.generate();
  const wrongPublicKey = Uint8Array.from(generated.secretKey);
  wrongPublicKey[63] ^= 1;
  const malformed = [
    "not-a-real-secret-0OIl",
    bs58.encode(new Uint8Array(32).fill(9)),
    bs58.encode(wrongPublicKey),
    "[1,2,3]",
    JSON.stringify(Array.from(generated.secretKey).map(() => 300)),
    JSON.stringify(Array.from(generated.secretKey).map(() => "7")),
    `[${Array.from(generated.secretKey).join(",")}`,
    JSON.stringify({ secret: bs58.encode(generated.secretKey) }),
  ];
  for (const value of malformed) {
    process.env.FEE_PAYER_SECRET_KEY = value;
    assert.throws(
      () => loadFeePayer(),
      (err) => {
        assert.ok(isAppError("CONFIG_MISSING", /FEE_PAYER_SECRET_KEY/)(err));
        assert.ok(!(err as Error).message.includes(value.slice(0, 12)));
        assert.ok(!(err as Error).message.includes(bs58.encode(generated.secretKey).slice(0, 12)));
        return true;
      },
    );
  }
});

function rpcReply(result: unknown) {
  return Response.json({ jsonrpc: "2.0", id: 1, result });
}

function sentBody(calls: { init?: RequestInit }[], index = 0) {
  return JSON.parse(String(calls[index].init?.body));
}

const TX_BASE64 = "AQAAAAAAAAAA";
const SIM_OPTIONS = { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true };

test("getBalance returns the lamports of an address", async () => {
  const { impl, calls } = fakeFetch(() => rpcReply({ context: { slot: 1 }, value: 1_236_912_690 }));
  assert.equal(await getBalance(KOX_MINT, { fetch: impl }), 1_236_912_690);
  assert.equal(calls.length, 1);
  assert.equal(sentBody(calls).method, "getBalance");
  assert.deepEqual(sentBody(calls).params, [KOX_MINT]);
});

test("getBalance rejects an invalid address without a request", async () => {
  const { impl, calls } = fakeFetch(() => rpcReply({ context: { slot: 1 }, value: 1 }));
  await assert.rejects(getBalance("abc", { fetch: impl }), isAppError("INVALID_INPUT", /address/));
  assert.equal(calls.length, 0);
});

test("getBalance maps a value that is not a lamport count to UPSTREAM_ERROR", async () => {
  for (const value of [null, "5", -1, 1.5, Number.MAX_VALUE]) {
    const { impl } = fakeFetch(() => rpcReply({ context: { slot: 1 }, value }));
    await assert.rejects(getBalance(KOX_MINT, { fetch: impl }), isAppError("UPSTREAM_ERROR", /balance/));
  }
  const noValue = fakeFetch(() => rpcReply(null));
  await assert.rejects(getBalance(KOX_MINT, { fetch: noValue.impl }), isAppError("UPSTREAM_ERROR", /balance/));
});

test("simulateAccounts simulates without signatures and reads the lamports of each address", async () => {
  const { impl, calls } = fakeFetch(() =>
    rpcReply({
      context: { slot: 1 },
      value: { err: null, logs: [], accounts: [{ lamports: 999_990_000, data: ["", "base64"] }, null] },
    }),
  );
  const result = await simulateAccounts(TX_BASE64, [KOX_MINT, USDC_MINT], { fetch: impl });
  assert.deepEqual(result, { err: null, lamports: [999_990_000, 0] });
  assert.equal(calls.length, 1);
  assert.equal(sentBody(calls).method, "simulateTransaction");
  assert.deepEqual(sentBody(calls).params, [
    TX_BASE64,
    { ...SIM_OPTIONS, accounts: { encoding: "base64", addresses: [KOX_MINT, USDC_MINT] } },
  ]);
});

test("simulateAccounts returns the simulation error and no lamports when the simulation fails", async () => {
  const err = { InstructionError: [2, { Custom: 1 }] };
  const { impl } = fakeFetch(() => rpcReply({ context: { slot: 1 }, value: { err, logs: [], accounts: null } }));
  assert.deepEqual(await simulateAccounts(TX_BASE64, [KOX_MINT], { fetch: impl }), { err, lamports: [] });
});

test("simulateAccounts rejects an invalid address without a request", async () => {
  const { impl, calls } = fakeFetch(() => rpcReply({ context: { slot: 1 }, value: { err: null, accounts: [] } }));
  await assert.rejects(simulateAccounts(TX_BASE64, [KOX_MINT, "abc"], { fetch: impl }), isAppError("INVALID_INPUT", /address/));
  assert.equal(calls.length, 0);
});

test("simulateAccounts maps a malformed result to UPSTREAM_ERROR", async () => {
  const results = [
    null,
    { context: { slot: 1 } },
    { context: { slot: 1 }, value: { err: null, accounts: [{ lamports: "5" }] } },
    { context: { slot: 1 }, value: { err: null, accounts: [{ data: [] }] } },
    { context: { slot: 1 }, value: { err: null, accounts: [{ lamports: -1 }] } },
    { context: { slot: 1 }, value: { err: null, accounts: "none" } },
  ];
  for (const result of results) {
    const { impl } = fakeFetch(() => rpcReply(result));
    await assert.rejects(simulateAccounts(TX_BASE64, [KOX_MINT], { fetch: impl }), isAppError("UPSTREAM_ERROR", /simulation/));
  }
});

const SIGNATURE = bs58.encode(new Uint8Array(64).fill(9));

test("getSignatureStatus searches the full history, counts confirmed and finalized as landed and gives the slot", async () => {
  const failure = { InstructionError: [3, { Custom: 6001 }] };
  const cases: [unknown, { landed: boolean; err: unknown } | null][] = [
    [null, null],
    [{ slot: 1, confirmations: 0, err: null, status: { Ok: null }, confirmationStatus: "processed" }, { landed: false, err: null }],
    [{ slot: 1, confirmations: 5, err: null, status: { Ok: null }, confirmationStatus: "confirmed" }, { landed: true, err: null }],
    [{ slot: 1, confirmations: null, err: failure, status: { Err: failure }, confirmationStatus: "finalized" }, { landed: true, err: failure }],
  ];
  for (const [status, expected] of cases) {
    const { impl, calls } = fakeFetch(() => rpcReply({ context: { slot: 480207667 }, value: [status] }));
    assert.deepEqual(await getSignatureStatus(SIGNATURE, { fetch: impl }), { value: expected, slot: 480207667 });
    assert.equal(sentBody(calls).method, "getSignatureStatuses");
    assert.deepEqual(sentBody(calls).params, [[SIGNATURE], { searchTransactionHistory: true }]);
  }
});

test("getSignatureStatus maps a malformed result to UPSTREAM_ERROR", async () => {
  const results = [
    null,
    { context: { slot: 1 } },
    { context: { slot: 1 }, value: "none" },
    { context: { slot: 1 }, value: [] },
    { context: { slot: 1 }, value: [null, null] },
    { context: { slot: 1 }, value: ["x"] },
    { context: { slot: 1 }, value: [{ confirmationStatus: "confirmed" }] },
  ];
  for (const result of results) {
    const { impl } = fakeFetch(() => rpcReply(result));
    await assert.rejects(getSignatureStatus(SIGNATURE, { fetch: impl }), isAppError("UPSTREAM_ERROR", /signature status/));
  }
});

const BLOCKHASH = bs58.encode(new Uint8Array(32).fill(3));
const NO_SLOT_CONTEXTS = [undefined, {}, { slot: null }, { slot: "480207666" }, { slot: 1.5 }];

test("getSignatureStatus and isBlockhashValid give a null slot when the answer has no whole context.slot", async () => {
  for (const context of NO_SLOT_CONTEXTS) {
    const status = fakeFetch(() => rpcReply({ context, value: [null] }));
    assert.deepEqual(await getSignatureStatus(SIGNATURE, { fetch: status.impl }), { value: null, slot: null }, JSON.stringify(context));
    const check = fakeFetch(() => rpcReply({ context, value: false }));
    assert.deepEqual(await isBlockhashValid(BLOCKHASH, { fetch: check.impl }), { value: false, slot: null }, JSON.stringify(context));
  }
});

test("isBlockhashValid asks at finalized commitment and returns the value and the slot", async () => {
  for (const value of [true, false]) {
    const { impl, calls } = fakeFetch(() => rpcReply({ context: { slot: 480207666 }, value }));
    assert.deepEqual(await isBlockhashValid(BLOCKHASH, { fetch: impl }), { value, slot: 480207666 });
    assert.equal(calls.length, 1);
    assert.equal(sentBody(calls).method, "isBlockhashValid");
    assert.deepEqual(sentBody(calls).params, [BLOCKHASH, { commitment: "finalized" }]);
  }
});

test("isBlockhashValid maps a malformed result to UPSTREAM_ERROR", async () => {
  const results = [
    null,
    true,
    { context: { slot: 1 } },
    { context: { slot: 1 }, value: null },
    { context: { slot: 1 }, value: "false" },
    { context: { slot: 1 }, value: 0 },
  ];
  for (const result of results) {
    const { impl } = fakeFetch(() => rpcReply(result));
    await assert.rejects(isBlockhashValid(BLOCKHASH, { fetch: impl }), isAppError("UPSTREAM_ERROR", /blockhash/));
  }
});

test("getBlockHeight reads the block height at finalized commitment", async () => {
  const { impl, calls } = fakeFetch(() => rpcReply(458215268));
  assert.equal(await getBlockHeight({ fetch: impl }), 458215268);
  assert.equal(calls.length, 1);
  assert.equal(sentBody(calls).method, "getBlockHeight");
  assert.deepEqual(sentBody(calls).params, [{ commitment: "finalized" }]);
});

test("getBlockHeight maps a height that is not a safe integer to UPSTREAM_ERROR", async () => {
  for (const result of [null, "458215268", 1.5, Number.MAX_SAFE_INTEGER + 2, { value: 1 }]) {
    const { impl } = fakeFetch(() => rpcReply(result));
    await assert.rejects(getBlockHeight({ fetch: impl }), isAppError("UPSTREAM_ERROR", /block height/), String(result));
  }
});
