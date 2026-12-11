import type { PublicKey, VersionedTransaction } from "@solana/web3.js";

/**
 * The only programs a sponsored swap may call at the top level: Compute Budget, Associated Token Account,
 * SPL Token, Token-2022, System and Jupiter v6. A program the fee payer signs for can spend its SOL,
 * so a new program enters this list only after review.
 */
export const ALLOWED_PROGRAMS: ReadonlySet<string> = new Set([
  "ComputeBudget111111111111111111111111111111",
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
  "11111111111111111111111111111111",
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
]);

export type GuardResult = { ok: true } | { ok: false; reason: string };

const REQUIRED_SIGNATURES = 2;
const ASSOCIATED_TOKEN_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const SYSTEM_PROGRAM = "11111111111111111111111111111111";
const ADVANCE_NONCE_ACCOUNT = 4;

/**
 * Associated Token instruction kinds that may use the fee payer as the funding account: 0 is Create and 1 is
 * CreateIdempotent. Empty data is the old form of Create. RecoverNested (2) and any other kind are excluded.
 */
const FUNDED_KINDS: ReadonlySet<number> = new Set([0, 1]);

function reject(reason: string): GuardResult {
  return { ok: false, reason };
}

/**
 * A System instruction is AdvanceNonceAccount when its data starts with the little-endian u32 4.
 */
function isNonceAdvance(program: string, data: Uint8Array): boolean {
  return program === SYSTEM_PROGRAM && data.length >= 4 && Buffer.from(data).readUInt32LE(0) === ADVANCE_NONCE_ACCOUNT;
}

/**
 * Returns the first broken structure rule, or null when the transaction keeps all of them.
 * Program ids resolve against the static keys only. An index past them points into a lookup table, which a
 * program id must never do, so it is a rejection. An account index past the static keys is not the fee payer:
 * the fee payer is static key 0, and the runtime refuses a transaction that loads one address twice.
 */
function brokenRule(tx: VersionedTransaction, feePayer: PublicKey, taker: PublicKey): string | null {
  if (taker.equals(feePayer)) return "taker is the fee payer";
  const keys = tx.message.staticAccountKeys.map((key) => key.toBase58());
  const payer = feePayer.toBase58();
  if (keys[0] !== payer) return "fee payer is not key 0";
  const signatures = tx.message.header.numRequiredSignatures;
  if (signatures !== REQUIRED_SIGNATURES) return `signature count is ${signatures}, not ${REQUIRED_SIGNATURES}`;
  if (keys[1] !== taker.toBase58()) return "second signer is not the taker";
  let funded = 0;
  for (const ix of tx.message.compiledInstructions) {
    const program = keys[ix.programIdIndex];
    if (program === undefined) return `program index ${ix.programIdIndex} is outside the static keys`;
    if (!ALLOWED_PROGRAMS.has(program)) return `program ${program} is not allowed`;
    if (isNonceAdvance(program, ix.data)) return "a durable nonce advance is not allowed";
    const lists = ix.accountKeyIndexes.map((index) => keys[index] === payer);
    if (!lists.includes(true)) continue;
    if (program !== ASSOCIATED_TOKEN_PROGRAM) return `program ${program} may not list the fee payer`;
    if (lists.lastIndexOf(true) !== 0) return "fee payer is not only the funding account of the associated token instruction";
    if (ix.data.length > 0 && !FUNDED_KINDS.has(ix.data[0])) return `associated token instruction ${ix.data[0]} may not list the fee payer`;
    funded += 1;
    if (funded > 1) return "more than one instruction lists the fee payer";
  }
  return null;
}

/**
 * Checks the shape of a sponsored swap before the fee payer signs it:
 * (1) static key 0 is the fee payer; (2) exactly 2 signatures, from the fee payer and the taker, who differ;
 * (3) every top-level program is in `ALLOWED_PROGRAMS`; (4) and (5) a top-level instruction lists the fee payer only
 * when it is an Associated Token Create or CreateIdempotent and the fee payer is its funding account (position 0)
 * and no other account. Thus no System, Token, Jupiter or Compute Budget instruction lists the fee payer.
 * (6) At most one instruction lists the fee payer. (7) No System AdvanceNonceAccount instruction, whatever its
 * accounts, because a durable nonce keeps a co-signed transaction valid long after the simulation.
 * A program can move lamports only from an account its instruction lists, so no call path, CPI included, can
 * spend the fee payer's SOL except the transaction fee and the rent of a new token account. This holds even when execution differs from
 * the simulation in `checkPayerLoss`.
 * It never throws: a transaction it cannot read is a rejection.
 */
export function checkStructure(tx: VersionedTransaction, p: { feePayer: PublicKey; taker: PublicKey }): GuardResult {
  try {
    const broken = brokenRule(tx, p.feePayer, p.taker);
    return broken === null ? { ok: true } : reject(broken);
  } catch {
    return reject("transaction is not readable");
  }
}

/**
 * Simulates the transaction (`deps.simulate` uses `sigVerify: false` and `replaceRecentBlockhash: true`) and compares
 * the fee payer's lamports now with its lamports after the simulation. The fee wallet holds SOL only, so this
 * covers every way the transaction can spend it, CPI included.
 * Rejects when the loss is over `maxLossLamports`, when the simulation error is anything but null, when a
 * balance is not a finite number, when the limit is not a finite non-negative number, and when any step throws.
 * The balance and the simulation run at the same time, so both read the chain at about the same moment.
 * Known limit: they are still two reads. A top-up of T between them lets a loss of at most T + maxLossLamports
 * pass, so the fee wallet's net loss stays bounded by maxLossLamports, and the funding rule in `checkStructure`
 * removes the drain path itself.
 */
export async function checkPayerLoss(
  tx: VersionedTransaction,
  p: { feePayer: PublicKey; maxLossLamports: number },
  deps: {
    getBalance(address: string): Promise<number>;
    simulate(txBase64: string, addresses: string[]): Promise<{ err: unknown; lamports: number[] }>;
  },
): Promise<GuardResult> {
  try {
    if (!Number.isFinite(p.maxLossLamports) || p.maxLossLamports < 0) return reject("loss limit is not a lamport amount");
    const payer = p.feePayer.toBase58();
    const txBase64 = Buffer.from(tx.serialize()).toString("base64");
    const [before, simulation] = await Promise.all([deps.getBalance(payer), deps.simulate(txBase64, [payer])]);
    const after = simulation.lamports[0];
    if (simulation.err !== null) return reject("simulation failed");
    if (!Number.isFinite(before) || !Number.isFinite(after)) return reject("fee payer balance is not a lamport amount");
    const loss = before - after;
    if (loss > p.maxLossLamports) return reject(`fee payer would lose ${loss} lamports`);
    return { ok: true };
  } catch {
    return reject("payer loss check could not run");
  }
}
