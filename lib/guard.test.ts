import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { ALLOWED_PROGRAMS, checkPayerLoss, checkStructure, type GuardResult } from "./guard.ts";

const feePayer = Keypair.generate().publicKey;
const taker = Keypair.generate().publicKey;
const stranger = Keypair.generate().publicKey;
const parties = { feePayer, taker };
const JUPITER = new PublicKey("JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4");
const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const ATA = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const TOKEN = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_2022 = new PublicKey("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
const mint = Keypair.generate().publicKey;
const recorded = JSON.parse(readFileSync(new URL("./__fixtures__/jup-order-tx.json", import.meta.url), "utf8"));

function swap(signers: PublicKey[] = [taker]): TransactionInstruction {
  const signerKeys = signers.map((pubkey) => ({ pubkey, isSigner: true, isWritable: false }));
  return new TransactionInstruction({
    programId: JUPITER,
    keys: [...signerKeys, { pubkey: stranger, isSigner: false, isWritable: true }],
    data: Buffer.from([1, 2, 3]),
  });
}

function build(instructions: TransactionInstruction[], payerKey = feePayer): VersionedTransaction {
  const message = new TransactionMessage({ payerKey, recentBlockhash: PublicKey.default.toBase58(), instructions });
  return new VersionedTransaction(message.compileToV0Message());
}

function ataCreate(funder: PublicKey, owner: PublicKey, data: number[] = [1]): TransactionInstruction {
  return new TransactionInstruction({
    programId: ATA,
    keys: [
      { pubkey: funder, isSigner: true, isWritable: true },
      { pubkey: stranger, isSigner: false, isWritable: true },
      { pubkey: owner, isSigner: false, isWritable: false },
      { pubkey: mint, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: TOKEN_2022, isSigner: false, isWritable: false },
    ],
    data: Buffer.from(data),
  });
}

const budget = ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 });

function assertRejected(result: GuardResult, reason: RegExp): void {
  assert.equal(result.ok, false);
  assert.match((result as { reason: string }).reason, reason);
}

function fakeDeps(before: unknown, simulation: unknown) {
  const calls = { getBalance: [] as string[], simulate: [] as [string, string[]][] };
  const deps = {
    getBalance: async (address: string) => {
      calls.getBalance.push(address);
      return before as number;
    },
    simulate: async (txBase64: string, addresses: string[]) => {
      calls.simulate.push([txBase64, addresses]);
      return simulation as { err: unknown; lamports: number[] };
    },
  };
  return { deps, calls };
}

const limit = { feePayer, maxLossLamports: 5_000_000 };

test("ALLOWED_PROGRAMS holds exactly the six swap programs", () => {
  assert.deepEqual(
    [...ALLOWED_PROGRAMS].sort(),
    [
      "ComputeBudget111111111111111111111111111111",
      "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
      "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
      "11111111111111111111111111111111",
      "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
    ].sort(),
  );
});

test("checkStructure accepts payer, taker and allowed programs", () => {
  assert.deepEqual(checkStructure(build([budget, swap()]), parties), { ok: true });
});

test("checkStructure rejects a fee payer that is not key 0", () => {
  assertRejected(checkStructure(build([budget, swap([taker, feePayer])], taker), parties), /key 0/);
});

test("checkStructure rejects a third signer", () => {
  assertRejected(checkStructure(build([budget, swap([taker, stranger])]), parties), /signature count is/);
});

test("checkStructure rejects a program outside the allowlist", () => {
  const memo = new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from("hi") });
  assertRejected(checkStructure(build([budget, swap(), memo]), parties), new RegExp(`${MEMO.toBase58()} is not allowed`));
});

test("checkStructure rejects a System transfer from the fee payer", () => {
  const drain = SystemProgram.transfer({ fromPubkey: feePayer, toPubkey: stranger, lamports: 1_000_000 });
  assertRejected(checkStructure(build([budget, swap(), drain]), parties), /11111111111111111111111111111111 may not list the fee payer/);
});

test("checkStructure accepts the recorded Jupiter order", () => {
  const tx = VersionedTransaction.deserialize(Buffer.from(recorded.order.transaction, "base64"));
  const p = { feePayer: new PublicKey(recorded.payer), taker: new PublicKey(recorded.taker) };
  assert.deepEqual(checkStructure(tx, p), { ok: true });
});

test("checkStructure rejects a transaction that only the fee payer signs", () => {
  const solo = new TransactionInstruction({ programId: JUPITER, keys: [{ pubkey: stranger, isSigner: false, isWritable: true }] });
  assertRejected(checkStructure(build([budget, solo]), parties), /signature count is/);
});

test("checkStructure rejects a second signer that is not the taker", () => {
  assertRejected(checkStructure(build([budget, swap([stranger])]), parties), /taker/);
});

test("checkStructure rejects a taker that is the fee payer", () => {
  const tx = build([budget, swap()]);
  tx.message.staticAccountKeys[1] = feePayer;
  assertRejected(checkStructure(tx, { feePayer, taker: feePayer }), /taker is the fee payer/);
});

test("checkStructure rejects a program id outside the static keys", () => {
  const tx = build([budget, swap()]);
  tx.message.compiledInstructions[1].programIdIndex = tx.message.staticAccountKeys.length;
  assertRejected(checkStructure(tx, parties), /outside the static keys/);
});

test("checkStructure rejects a System instruction that lists the fee payer in any position", () => {
  const refund = SystemProgram.transfer({ fromPubkey: taker, toPubkey: feePayer, lamports: 1 });
  assertRejected(checkStructure(build([budget, swap(), refund]), parties), /11111111111111111111111111111111 may not list the fee payer/);
});

test("checkStructure accepts a System instruction that does not list the fee payer", () => {
  const tip = SystemProgram.transfer({ fromPubkey: taker, toPubkey: stranger, lamports: 1 });
  assert.deepEqual(checkStructure(build([budget, swap(), tip]), parties), { ok: true });
});

test("checkStructure accepts an Associated Token create with the fee payer as the funding account", () => {
  for (const data of [[], [0], [1]]) {
    assert.deepEqual(checkStructure(build([budget, ataCreate(feePayer, taker, data), swap()]), parties), { ok: true });
  }
});

test("checkStructure rejects the fee payer listed by a Jupiter instruction", () => {
  const route = new TransactionInstruction({
    programId: JUPITER,
    keys: [
      { pubkey: taker, isSigner: true, isWritable: false },
      { pubkey: feePayer, isSigner: false, isWritable: true },
    ],
  });
  assertRejected(checkStructure(build([budget, route]), parties), new RegExp(`${JUPITER.toBase58()} may not list the fee payer`));
});

test("checkStructure rejects the fee payer in every program but the Associated Token program", () => {
  for (const programId of [TOKEN, TOKEN_2022, ComputeBudgetProgram.programId, SystemProgram.programId]) {
    const ix = new TransactionInstruction({ programId, keys: [{ pubkey: feePayer, isSigner: false, isWritable: true }], data: Buffer.from([0]) });
    assertRejected(checkStructure(build([budget, swap(), ix]), parties), new RegExp(`${programId.toBase58()} may not list the fee payer`));
  }
});

test("checkStructure rejects the fee payer at Associated Token position 2", () => {
  assertRejected(checkStructure(build([budget, ataCreate(taker, feePayer), swap()]), parties), /funding account/);
});

test("checkStructure rejects the fee payer at the funding position and at another position", () => {
  assertRejected(checkStructure(build([budget, ataCreate(feePayer, feePayer), swap()]), parties), /funding account/);
});

test("checkStructure rejects Associated Token RecoverNested and unknown instructions that list the fee payer", () => {
  for (const kind of [2, 3, 255]) {
    const tx = build([budget, ataCreate(feePayer, taker, [kind]), swap()]);
    assertRejected(checkStructure(tx, parties), new RegExp(`associated token instruction ${kind} may not list the fee payer`));
  }
});

test("checkStructure rejects a second instruction funded by the fee payer", () => {
  const tx = build([budget, ataCreate(feePayer, taker), ataCreate(feePayer, stranger), swap()]);
  assertRejected(checkStructure(tx, parties), /more than one instruction lists the fee payer/);
});

test("checkStructure rejects a durable nonce advance", () => {
  const nonce = SystemProgram.nonceAdvance({ noncePubkey: stranger, authorizedPubkey: taker });
  assertRejected(checkStructure(build([nonce, budget, swap()]), parties), /durable nonce/);
});

test("checkStructure reads an account index past the static keys as not the fee payer", () => {
  const tx = build([budget, ataCreate(feePayer, taker), swap()]);
  tx.message.compiledInstructions[1].accountKeyIndexes[3] = tx.message.staticAccountKeys.length + 7;
  assert.deepEqual(checkStructure(tx, parties), { ok: true });
  tx.message.compiledInstructions[1].accountKeyIndexes[0] = tx.message.staticAccountKeys.length;
  assert.deepEqual(checkStructure(tx, parties), { ok: true });
});

test("checkStructure returns a rejection for an unreadable transaction instead of throwing", () => {
  for (const tx of [{}, null, { message: { staticAccountKeys: "x" } }]) {
    assertRejected(checkStructure(tx as unknown as VersionedTransaction, parties), /not readable/);
  }
  assertRejected(checkStructure(build([budget, swap()]), { feePayer, taker: null as unknown as PublicKey }), /not readable/);
});

test("checkPayerLoss accepts a loss under the limit", async () => {
  const tx = build([budget, swap()]);
  const { deps, calls } = fakeDeps(1_000_000_000, { err: null, lamports: [999_990_000] });
  assert.deepEqual(await checkPayerLoss(tx, limit, deps), { ok: true });
  assert.deepEqual(calls.getBalance, [feePayer.toBase58()]);
  assert.deepEqual(calls.simulate, [[Buffer.from(tx.serialize()).toString("base64"), [feePayer.toBase58()]]]);
});

test("checkPayerLoss rejects a loss over the limit", async () => {
  const { deps } = fakeDeps(1_000_000_000, { err: null, lamports: [994_000_000] });
  assertRejected(await checkPayerLoss(build([budget, swap()]), limit, deps), /lose 6000000 lamports/);
});

test("checkPayerLoss accepts a loss equal to the limit", async () => {
  const { deps } = fakeDeps(1_000_000_000, { err: null, lamports: [995_000_000] });
  assert.deepEqual(await checkPayerLoss(build([budget, swap()]), limit, deps), { ok: true });
});

test("checkPayerLoss rejects a failed simulation", async () => {
  const { deps } = fakeDeps(1_000_000_000, { err: { InstructionError: [3, { Custom: 6001 }] }, lamports: [999_990_000] });
  assertRejected(await checkPayerLoss(build([budget, swap()]), limit, deps), /simulation failed/);
});

test("checkPayerLoss rejects a simulation without an explicit null error", async () => {
  const { deps } = fakeDeps(1_000_000_000, { lamports: [999_990_000] });
  assertRejected(await checkPayerLoss(build([budget, swap()]), limit, deps), /simulation failed/);
});

test("checkPayerLoss rejects when the balance read or the simulation throws", async () => {
  const tx = build([budget, swap()]);
  const ok = fakeDeps(1_000_000_000, { err: null, lamports: [999_990_000] }).deps;
  const boom = async () => {
    throw new Error("rpc down");
  };
  assertRejected(await checkPayerLoss(tx, limit, { ...ok, getBalance: boom }), /could not run/);
  assertRejected(await checkPayerLoss(tx, limit, { ...ok, simulate: boom }), /could not run/);
});

test("checkPayerLoss rejects a missing or malformed lamport value", async () => {
  const tx = build([budget, swap()]);
  const cases: [unknown, unknown][] = [
    [1_000_000_000, { err: null, lamports: [] }],
    [1_000_000_000, { err: null, lamports: [Number.NaN] }],
    [1_000_000_000, { err: null, lamports: [Number.NEGATIVE_INFINITY] }],
    [1_000_000_000, { err: null, lamports: ["999990000"] }],
    [Number.NaN, { err: null, lamports: [999_990_000] }],
    [Number.POSITIVE_INFINITY, { err: null, lamports: [999_990_000] }],
    ["1000000000", { err: null, lamports: [999_990_000] }],
  ];
  for (const [before, simulation] of cases) {
    assertRejected(await checkPayerLoss(tx, limit, fakeDeps(before, simulation).deps), /not a lamport amount/);
  }
});

test("checkPayerLoss rejects a malformed simulation result", async () => {
  for (const simulation of [null, { err: null }, { err: null, lamports: "999990000" }]) {
    assertRejected(await checkPayerLoss(build([budget, swap()]), limit, fakeDeps(1_000_000_000, simulation).deps), /could not run|not a lamport amount/);
  }
});

test("checkPayerLoss rejects a limit that is not a lamport amount, before any request", async () => {
  for (const maxLossLamports of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    const { deps, calls } = fakeDeps(1_000_000_000, { err: null, lamports: [999_990_000] });
    assertRejected(await checkPayerLoss(build([budget, swap()]), { feePayer, maxLossLamports }, deps), /limit/);
    assert.equal(calls.getBalance.length + calls.simulate.length, 0);
  }
});

test("checkPayerLoss rejects a transaction that cannot be serialized", async () => {
  const { deps } = fakeDeps(1_000_000_000, { err: null, lamports: [999_990_000] });
  assertRejected(await checkPayerLoss({} as VersionedTransaction, limit, deps), /could not run/);
});

test("checkPayerLoss returns a rejection for unreadable parameters instead of throwing", async () => {
  const { deps } = fakeDeps(1_000_000_000, { err: null, lamports: [999_990_000] });
  const bad = [null, { feePayer: null, maxLossLamports: 5_000_000 }];
  for (const p of bad) {
    assertRejected(await checkPayerLoss(build([budget, swap()]), p as unknown as typeof limit, deps), /could not run/);
  }
});
