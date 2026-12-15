import { mkdir, writeFile } from "node:fs/promises";

const OUT = new URL("../packages/core/__fixtures__/", import.meta.url);
const ORDER_URL = "https://api.jup.ag/swap/v2/order";
const RPC_URL = "https://api.mainnet-beta.solana.com";
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const KOX_MINT = "XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ";
const SBUXX_MINT = "Xs9gd8SGbYQn9kkUYQayn46BdqQbvvUshEF6ZpRAzM7";
const AMOUNT = "1000000";
const JUPITER_GAP_MS = 2600;
const failed: string[] = [];

/**
 * The route filter must match the one `quote` in packages/core/jupiter.ts sends.
 * The recorded no-route shape is only valid for that filter.
 */
const EXCLUDE_ROUTERS = "jupiterz,dflow,okx";

/**
 * Sends one keyless GET to the Jupiter order endpoint, without a taker, so no transaction is built.
 * Returns the HTTP status and the parsed body only.
 */
async function order(outputMint: string): Promise<{ status: number; body: unknown }> {
  const query = new URLSearchParams({
    inputMint: USDC_MINT,
    outputMint,
    amount: AMOUNT,
    excludeRouters: EXCLUDE_ROUTERS,
  });
  const res = await fetch(`${ORDER_URL}?${query}`, { signal: AbortSignal.timeout(30000) });
  return { status: res.status, body: await res.json() };
}

async function save(file: string, body: unknown): Promise<void> {
  const text = `${JSON.stringify(body, null, 2)}\n`;
  await writeFile(new URL(file, OUT), text);
  console.log(`ok ${file} ${text.length} bytes`);
}

/**
 * Runs one recording step. A failed step writes nothing and is listed at the end.
 */
async function step(file: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await save(file, await run());
  } catch (err) {
    failed.push(file);
    console.log(`FAILED ${file} ${err instanceof Error ? err.message : "error"}`);
  }
}

await mkdir(OUT, { recursive: true });

await step("jup-quote-kox.json", async () => {
  const { status, body } = await order(KOX_MINT);
  if (status !== 200) throw new Error(`status ${status}`);
  return body;
});

await new Promise((resolve) => setTimeout(resolve, JUPITER_GAP_MS));

await step("jup-quote-sbuxx.json", order.bind(null, SBUXX_MINT));

await step("mint-kox.json", async () => {
  const res = await fetch(RPC_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [KOX_MINT, { encoding: "jsonParsed" }] }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.json();
});

if (failed.length) console.log(`Not recorded: ${failed.join(", ")}`);
