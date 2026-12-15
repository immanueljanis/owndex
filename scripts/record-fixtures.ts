import { mkdir, writeFile } from "node:fs/promises";

const BASE = "https://pro-api.coingecko.com/api/v3";
const OUT = new URL("../packages/core/__fixtures__/", import.meta.url);
const KOX_MINT = "XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ";
const WALLET = "4gtnFprfzM2CRtRZeh8BuscNFTKvkvF4Cfzb1uneuAJs";
const RWA_IDS = new Set([
  "coca-cola",
  "coca-cola-consolidated",
  "meta-platforms",
  "alphabet-class-a",
  "alphabet-class-c",
  "apple",
  "mcdonald-s",
  "starbucks",
  "sony",
  "sony-group",
  "nike",
  "spdr-s-p-500-etf-trust",
  "gold",
  "crude-oil-brent-futures",
  "kanzhun",
]);
const XSTOCK_IDS = new Set(["coca-cola-xstock", "meta-xstock", "starbucks-xstock", "apple-xstock"]);
const RWA_QUERY = "tokens=true&tokenized_market_data=true&perps_market_data=true";
const failed: string[] = [];

/**
 * Fetches one CoinGecko path and returns the parsed body.
 * The path always carries a query string, because the API answers 404 to a bare path.
 * The key goes only in the request header and never appears in a message.
 */
async function get(path: string): Promise<any> {
  const url = `${BASE}${path}${path.includes("?") ? "" : "?"}`;
  const res = await fetch(url, {
    headers: { "x-cg-pro-api-key": process.env.COINGECKO_API_KEY ?? "" },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`status ${res.status}`);
  return res.json();
}

/**
 * Fetches `path`, trims the body and writes it to `packages/core/__fixtures__/<file>`.
 * A failed endpoint writes nothing and is listed at the end.
 */
async function record(file: string, path: string, trim: (body: any) => unknown = (body) => body): Promise<any> {
  try {
    const body = trim(await get(path));
    const text = `${JSON.stringify(body)}\n`;
    await writeFile(new URL(file, OUT), text);
    console.log(`ok ${file} ${text.length} bytes`);
    return body;
  } catch (err) {
    failed.push(file);
    console.log(`FAILED ${file} ${err instanceof Error ? err.message : "error"}`);
    return null;
  }
}

function solanaMints(rwa: any): string {
  const mints: string[] = (rwa?.tokens ?? []).map((t: any) => t.platforms?.solana).filter(Boolean);
  return mints.join(",");
}

async function recordSolTokens(file: string, rwa: any): Promise<void> {
  const mints = solanaMints(rwa);
  if (!mints) {
    failed.push(file);
    console.log(`FAILED ${file} no Solana mints`);
    return;
  }
  await record(file, `/onchain/networks/solana/tokens/multi/${mints}`);
}

await mkdir(OUT, { recursive: true });
await record("rwas-list.json", "/rwas/list", (list: any[]) => list.filter((e) => RWA_IDS.has(e.id)));
const cola = await record("rwa-coca-cola.json", `/rwas/coca-cola?${RWA_QUERY}`);
const starbucks = await record("rwa-starbucks.json", `/rwas/starbucks?${RWA_QUERY}`);
await record("chart-coca-cola.json", "/rwas/coca-cola/market_chart?days=365");
await recordSolTokens("sol-tokens-coca-cola.json", cola);
await recordSolTokens("sol-tokens-starbucks.json", starbucks);
await record("holders-kox.json", `/onchain/networks/solana/tokens/${KOX_MINT}/holders_chart`);
await record("issuers-list.json", "/rwas/issuers/list");
await record("issuer-xstocks.json", "/rwas/issuers/xstocks-ecosystem", (issuer: any) => ({
  ...issuer,
  tokens: issuer.tokens.filter((t: any) => XSTOCK_IDS.has(t.id)),
}));
await record("wallet-balances.json", `/onchain/wallets/${WALLET}/balances?networks=solana`);
await record("wallet-pnl.json", `/onchain/wallets/${WALLET}/pnl?networks=solana&per_page=300`);

if (failed.length) console.log(`Not recorded: ${failed.join(", ")}`);
