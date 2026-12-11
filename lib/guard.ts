import { SystemProgram, type PublicKey, type VersionedTransaction } from "@solana/web3.js";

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
const SYSTEM_PROGRAM = SystemProgram.programId.toBase58();

function reject(reason: string): GuardResult {
  return { ok: false, reason };
}

/**
 * Returns the first broken structure rule, or null when the transaction keeps all of them.
 * Program ids resolve against the static keys only. An index past them points into a lookup table, which a
 * program id must never do, so it is a rejection. A System instruction account that resolves into a lookup table
 * cannot be the fee payer, because the runtime refuses a transaction that loads one address twice.
 */
function brokenRule(tx: VersionedTransaction, feePayer: PublicKey, taker: PublicKey): string | null {
  if (taker.equals(feePayer)) return "taker is the fee payer";
  const keys = tx.message.staticAccountKeys.map((key) => key.toBase58());
  const payer = feePayer.toBase58();
  if (keys[0] !== payer) return "fee payer is not key 0";
  const signatures = tx.message.header.numRequiredSignatures;
  if (signatures !== REQUIRED_SIGNATURES) return `signature count is ${signatures}, not ${REQUIRED_SIGNATURES}`;
  if (keys[1] !== taker.toBase58()) return "second signer is not the taker";
  for (const ix of tx.message.compiledInstructions) {
    const program = keys[ix.programIdIndex];
    if (program === undefined) return `program index ${ix.programIdIndex} is outside the static keys`;
    if (!ALLOWED_PROGRAMS.has(program)) return `program ${program} is not allowed`;
    if (program === SYSTEM_PROGRAM && ix.accountKeyIndexes.some((index) => keys[index] === payer)) {
      return "a System instruction lists the fee payer";
    }
  }
  return null;
}

/**
 * Checks the shape of a sponsored swap before the fee payer signs it:
 * (1) static key 0 is the fee payer; (2) exactly 2 signatures, from the fee payer and the taker, who differ;
 * (3) every top-level program is in `ALLOWED_PROGRAMS`; (4) no top-level System instruction lists the fee payer.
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
