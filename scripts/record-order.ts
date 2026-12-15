import { writeFile } from "node:fs/promises";
import { VersionedTransaction } from "@solana/web3.js";
import { AppError } from "@owndex/core/http.ts";
import { USDC_MINT, getOrder } from "@owndex/core/jupiter.ts";
import { getBalance, simulateAccounts } from "@owndex/core/solana.ts";

/**
 * Records one sponsored Jupiter order for the fee-payer guard tests, then simulates it on mainnet.
 * Run: `node --conditions=react-server scripts/record-order.ts`. It loads no `.env`, so the request is keyless
 * and the RPC is the public endpoint. Nothing is signed: the order request and the simulation only read.
 * Jupiter refuses an order whose payer holds no SOL, so the payer is a public address that holds SOL.
 * The fixture is written only when `getOrder` accepts an HTTP 200 answer with a transaction.
 */
const OUT = new URL("../packages/core/__fixtures__/jup-order-tx.json", import.meta.url);
const KOX_MINT = "XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ";
const TAKER = "E9LBfA9FkqXnNF86WqN4fQJmDNUEevJruvGUJ1tPDA8E";
const PAYER = "4gtnFprfzM2CRtRZeh8BuscNFTKvkvF4Cfzb1uneuAJs";
const AMOUNT = 1_000_000n;
const MIN_PAYER_LAMPORTS = 10_000_000;

const replies: { status: number; body: unknown }[] = [];

/**
 * Passes the request to `fetch` and keeps a copy of the status and the JSON body for the fixture.
 */
async function capture(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, init);
  replies.push({ status: res.status, body: await res.clone().json().catch(() => null) });
  return res;
}

function fail(message: string): never {
  console.log(`FAILED ${message}`);
  process.exit(1);
}

const payerLamports = await getBalance(PAYER);
console.log(`payer ${PAYER} holds ${payerLamports} lamports`);
if (payerLamports < MIN_PAYER_LAMPORTS) fail(`payer holds under ${MIN_PAYER_LAMPORTS} lamports`);

let transaction: string;
try {
  ({ transaction } = await getOrder(
    { inputMint: USDC_MINT, outputMint: KOX_MINT, amount: AMOUNT, taker: TAKER, payer: PAYER },
    { fetch: capture },
  ));
} catch (err) {
  const reply = replies.at(-1);
  const body = reply?.body as { errorCode?: unknown; error?: unknown } | null | undefined;
  const code = err instanceof AppError ? err.code : "error";
  fail(`order status ${reply?.status ?? "none"} code ${code} jupiterErrorCode ${body?.errorCode ?? "none"} error ${body?.error ?? "none"}`);
}

await writeFile(OUT, `${JSON.stringify({ payer: PAYER, taker: TAKER, order: replies.at(-1)?.body }, null, 2)}\n`);
console.log(`ok jup-order-tx.json`);

const tx = VersionedTransaction.deserialize(Buffer.from(transaction, "base64"));
const keys = tx.message.staticAccountKeys.map((key) => key.toBase58());
const { numRequiredSignatures } = tx.message.header;
console.log(`version ${tx.version} requiredSignatures ${numRequiredSignatures} staticKeys ${keys.length} lookupTables ${tx.message.addressTableLookups.length}`);
console.log(`signers ${keys.slice(0, numRequiredSignatures).join(" ")}`);
tx.message.compiledInstructions.forEach((ix, i) => {
  const program = keys[ix.programIdIndex] ?? `outside static keys (index ${ix.programIdIndex})`;
  const listsPayer = ix.accountKeyIndexes.some((index) => keys[index] === PAYER);
  console.log(`ix ${i} program ${program} accounts ${ix.accountKeyIndexes.length} listsPayer ${listsPayer}`);
});

const before = await getBalance(PAYER);
const simulation = await simulateAccounts(transaction, [PAYER]);
const after = simulation.lamports[0];
console.log(`simulation err ${JSON.stringify(simulation.err)}`);
console.log(`payer lamports before ${before} after ${after ?? "none"} loss ${after === undefined ? "none" : before - after}`);
