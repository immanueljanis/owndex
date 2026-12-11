import { Keypair } from "@solana/web3.js";
import bs58 from "bs58";
import { AppError } from "./http.ts";
import { cached } from "./cache.ts";
import { optionalEnv, requireEnv } from "./env.ts";
import type { Fetch } from "./cg.ts";

const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";
const TIMEOUT_MS = 8000;
const MINT_TTL_MS = 3600000;
const SECRET_NAME = "FEE_PAYER_SECRET_KEY";

type ScaledUiAmount = { multiplier: number; newMultiplier: number; effectiveSeconds: number };
type MintAccount = { decimals: number; scaled: ScaledUiAmount | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function badMint(): AppError {
  return new AppError("UPSTREAM_ERROR", "Solana RPC returned an invalid mint account");
}

/**
 * Sends one JSON-RPC call to `SOLANA_RPC_URL` (default: the public mainnet-beta endpoint) and returns `result`.
 * The URL may carry a provider key, so no error message contains it, the request body or the upstream text.
 * An HTTP error, a JSON-RPC error, a body that is not JSON-RPC, a network failure or a timeout maps to UPSTREAM_ERROR.
 */
export async function rpc<T>(method: string, params: unknown[], deps: { fetch?: Fetch } = {}): Promise<T> {
  const url = optionalEnv("SOLANA_RPC_URL") ?? DEFAULT_RPC_URL;
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new AppError("UPSTREAM_ERROR", "Solana RPC request failed");
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new AppError("UPSTREAM_ERROR", `Solana RPC request failed (${res.status})`);
  }
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new AppError("UPSTREAM_ERROR", "Solana RPC response was not valid JSON");
  }
  if (!isRecord(body) || body.error !== undefined || !("result" in body)) {
    throw new AppError("UPSTREAM_ERROR", "Solana RPC returned an error");
  }
  return body.result as T;
}

function isLamports(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function requireAddresses(addresses: string[]): void {
  if (!addresses.every(isValidAddress)) throw new AppError("INVALID_INPUT", "Invalid Solana address");
}

/**
 * Reads the lamports of one address with `getBalance` at the RPC default commitment.
 * An invalid address throws INVALID_INPUT before any request. A value that is not a whole, non-negative,
 * safe number throws UPSTREAM_ERROR, so a malformed answer never reaches a money check.
 */
export async function getBalance(address: string, deps: { fetch?: Fetch } = {}): Promise<number> {
  requireAddresses([address]);
  const result = await rpc<unknown>("getBalance", [address], deps);
  const value = isRecord(result) ? result.value : undefined;
  if (!isLamports(value)) throw new AppError("UPSTREAM_ERROR", "Solana RPC returned an invalid balance");
  return value;
}

function badSimulation(): AppError {
  return new AppError("UPSTREAM_ERROR", "Solana RPC returned an invalid simulation");
}

function accountLamports(account: unknown): number {
  if (account === null) return 0;
  if (!isRecord(account) || !isLamports(account.lamports)) throw badSimulation();
  return account.lamports;
}

/**
 * Simulates an unsigned transaction with `simulateTransaction` (`sigVerify: false`, `replaceRecentBlockhash: true`)
 * and reads the lamports that `addresses` hold after it, in the same order.
 * A missing account reads as 0 lamports. `err` is the simulation error as the RPC gives it, null on success.
 * A failed simulation has no accounts, so `lamports` is then empty.
 * An invalid address throws INVALID_INPUT before any request. A malformed result throws UPSTREAM_ERROR.
 */
export async function simulateAccounts(
  txBase64: string,
  addresses: string[],
  deps: { fetch?: Fetch } = {},
): Promise<{ err: unknown; lamports: number[] }> {
  requireAddresses(addresses);
  const options = { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, accounts: { encoding: "base64", addresses } };
  const result = await rpc<unknown>("simulateTransaction", [txBase64, options], deps);
  const value = isRecord(result) && isRecord(result.value) ? result.value : null;
  if (value === null) throw badSimulation();
  const accounts = value.accounts ?? [];
  if (!Array.isArray(accounts)) throw badSimulation();
  return { err: value.err, lamports: accounts.map(accountLamports) };
}

/**
 * Reads the block height at finalized commitment with `getBlockHeight`. A value that is not a safe integer throws
 * UPSTREAM_ERROR, so a malformed answer never reaches the expiry rule.
 */
export async function getBlockHeight(deps: { fetch?: Fetch } = {}): Promise<number> {
  const height = await rpc<unknown>("getBlockHeight", [{ commitment: "finalized" }], deps);
  if (!Number.isSafeInteger(height)) throw new AppError("UPSTREAM_ERROR", "Solana RPC returned an invalid block height");
  return height as number;
}

/**
 * One RPC answer with `slot`, the `context.slot` of the bank the node read for it. `slot` is null when the answer has
 * no whole `context.slot`, so a caller cannot place the answer and must treat it as from an unknown node view.
 */
export type SlotAnswer<T> = { value: T; slot: number | null };

export type SignatureStatus = { landed: boolean; err: unknown };

function contextSlot(result: unknown): number | null {
  const slot = isRecord(result) && isRecord(result.context) ? result.context.slot : undefined;
  return Number.isSafeInteger(slot) ? (slot as number) : null;
}

function badStatus(): AppError {
  return new AppError("UPSTREAM_ERROR", "Solana RPC returned an invalid signature status");
}

/**
 * Reads the status of one transaction signature (base58) with `getSignatureStatuses` and
 * `searchTransactionHistory: true`, so an older landed signature is still found. `value` is null when the RPC does not
 * know the signature. `landed` is true at `confirmed` or `finalized` and false at `processed`. `err` is the transaction
 * error, null on success. `slot` is the answer's `context.slot`, the bank the node read the status cache from.
 * A result that is not exactly one status, or a status without an `err` field, throws UPSTREAM_ERROR.
 * Callers pass a signature the server made, and it travels in the request body, never in the URL.
 */
export async function getSignatureStatus(
  signature: string,
  deps: { fetch?: Fetch } = {},
): Promise<SlotAnswer<SignatureStatus | null>> {
  const result = await rpc<unknown>("getSignatureStatuses", [[signature], { searchTransactionHistory: true }], deps);
  const values = isRecord(result) && Array.isArray(result.value) ? result.value : [];
  if (values.length !== 1) throw badStatus();
  const status: unknown = values[0];
  const slot = contextSlot(result);
  if (status === null) return { value: null, slot };
  if (!isRecord(status) || status.err === undefined) throw badStatus();
  const landed = status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized";
  return { value: { landed, err: status.err }, slot };
}

/**
 * Reads with `isBlockhashValid` at finalized commitment whether the RPC node's finalized bank holds `blockhash`
 * (base58) as a valid recent blockhash, and the answer's `context.slot`, the finalized slot the node read. True means
 * that a transaction with it can still land. False has two causes: the
 * blockhash expired, so no later block can take the transaction, or the finalized bank does not hold it yet, because
 * the blockhash is newer than that bank or the node lags. Thus false alone does not prove an expiry; a caller must
 * rule out the second cause, for example by the age of the blockhash.
 * A result without a boolean `value` throws UPSTREAM_ERROR. Callers pass a blockhash from a message the server
 * signed.
 */
export async function isBlockhashValid(blockhash: string, deps: { fetch?: Fetch } = {}): Promise<SlotAnswer<boolean>> {
  const result = await rpc<unknown>("isBlockhashValid", [blockhash, { commitment: "finalized" }], deps);
  const value = isRecord(result) ? result.value : undefined;
  if (typeof value !== "boolean") throw new AppError("UPSTREAM_ERROR", "Solana RPC returned an invalid blockhash status");
  return { value, slot: contextSlot(result) };
}

function positive(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw badMint();
  return n;
}

function parseScaledUiAmount(state: Record<string, unknown>): ScaledUiAmount {
  const effectiveSeconds = Number(state.newMultiplierEffectiveTimestamp);
  if (!Number.isFinite(effectiveSeconds)) throw badMint();
  return { multiplier: positive(state.multiplier), newMultiplier: positive(state.newMultiplier), effectiveSeconds };
}

function parseMintAccount(result: unknown): MintAccount {
  const data = isRecord(result) && isRecord(result.value) && isRecord(result.value.data) ? result.value.data : null;
  const parsed = data !== null && isRecord(data.parsed) ? data.parsed : null;
  const info = parsed !== null && parsed.type === "mint" && isRecord(parsed.info) ? parsed.info : null;
  if (info === null || typeof info.decimals !== "number") throw new AppError("UNKNOWN_MINT", "Address is not a token mint");
  const extensions: unknown[] = Array.isArray(info.extensions) ? info.extensions : [];
  const scaled = extensions.find((e) => isRecord(e) && e.extension === "scaledUiAmountConfig");
  if (scaled === undefined) return { decimals: info.decimals, scaled: null };
  if (!isRecord(scaled) || !isRecord(scaled.state)) throw badMint();
  return { decimals: info.decimals, scaled: parseScaledUiAmount(scaled.state) };
}

/**
 * Reads the decimals and the scaled UI multiplier of a token mint with `getAccountInfo` in `jsonParsed` form.
 * A mint with no `scaledUiAmountConfig` has multiplier 1. With one, the multiplier is `newMultiplier` from its
 * effective time on and `multiplier` before it, the same rule Token-2022 applies on chain.
 * The parsed account is cached for 1 hour. The multiplier is chosen at each call from `now()`, in milliseconds,
 * so a scheduled switch takes effect on time even while the account is cached.
 * Callers pass mints from the mint index, because the cache has no size limit.
 * An invalid address throws INVALID_INPUT. A missing account or an account that is not a mint throws UNKNOWN_MINT.
 */
export async function getMintInfo(
  mint: string,
  deps: { fetch?: Fetch; now?: () => number } = {},
): Promise<{ decimals: number; uiMultiplier: number }> {
  if (!isValidAddress(mint)) throw new AppError("INVALID_INPUT", "Invalid Solana address");
  const account = await cached(`mint-info:${mint}`, MINT_TTL_MS, async () =>
    parseMintAccount(await rpc<unknown>("getAccountInfo", [mint, { encoding: "jsonParsed" }], deps)),
  );
  const { scaled } = account;
  const nowSeconds = (deps.now ?? Date.now)() / 1000;
  const uiMultiplier = scaled === null ? 1 : nowSeconds >= scaled.effectiveSeconds ? scaled.newMultiplier : scaled.multiplier;
  return { decimals: account.decimals, uiMultiplier };
}

/**
 * The one shared Solana address check: base58 text that decodes to exactly 32 bytes.
 * It does not test the curve, so mints and program derived addresses pass.
 * The length check runs first, so a long string never reaches the decoder.
 */
export function isValidAddress(s: string): boolean {
  if (typeof s !== "string" || s.length < 32 || s.length > 44) return false;
  try {
    return bs58.decode(s).length === 32;
  } catch {
    return false;
  }
}

function decodeJsonSecret(raw: string): Uint8Array {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || parsed.length !== 64 || !parsed.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    throw new Error("not a 64 byte array");
  }
  return Uint8Array.from(parsed);
}

/**
 * Loads the fee payer keypair from `FEE_PAYER_SECRET_KEY`: a base58 string or a JSON array of 64 numbers.
 * A missing variable and a malformed secret both throw CONFIG_MISSING.
 * The error text names the variable only. It never carries the value or a parser message, which can quote the value.
 */
export function loadFeePayer(): Keypair {
  const raw = requireEnv(SECRET_NAME).trim();
  try {
    return Keypair.fromSecretKey(raw.startsWith("[") ? decodeJsonSecret(raw) : bs58.decode(raw));
  } catch {
    throw new AppError("CONFIG_MISSING", `${SECRET_NAME} is not a valid secret key`);
  }
}
