import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DEFAULT_BASE_URL = "http://localhost:3000";
const REQUEST_TIMEOUT_MS = 60000;
const ATTRIBUTION = "Data by CoinGecko API";
const ERROR_CODE = /^[A-Z_]{1,40}$/;

/**
 * Holds one stock token (SPYX), so the wallet route returns a non-empty `holdings` list.
 */
const WALLET = "E9LBfA9FkqXnNF86WqN4fQJmDNUEevJruvGUJ1tPDA8E";

export type Reply = { status: number; cacheControl: string | null; body: any };

/**
 * One request to the running server. `expect` returns the reason the body is wrong, or null when it is right.
 * `show` returns the key fields for the output line and must not throw on any body.
 */
export type Check = {
  name: string;
  path: string;
  expect(body: any): string | null;
  show(body: any): string;
};

export const CHECKS: Check[] = [
  {
    name: "search",
    path: "/api/search?q=coca",
    expect: (body) => (body?.results?.some?.((r: any) => r?.id === "coca-cola") ? null : "results has no coca-cola"),
    show: (body) => `results=${body?.results?.length} ids=${body?.results?.map?.((r: any) => r?.id).join(",")}`,
  },
  {
    name: "brand coca-cola",
    path: "/api/brand/coca-cola",
    expect: (body) => (body?.tradable === true ? null : "tradable is not true"),
    show: (body) =>
      `tradable=${body?.tradable} price=${body?.price?.usd} liquidity=${body?.liquidity?.level} versions=${body?.versions?.length}`,
  },
  {
    name: "brand starbucks",
    path: "/api/brand/starbucks",
    expect: (body) => (body?.tradable === false ? null : "tradable is not false"),
    show: (body) =>
      `tradable=${body?.tradable} price=${body?.price?.usd} liquidity=${body?.liquidity?.level} versions=${body?.versions?.length}`,
  },
  {
    name: "best coca-cola",
    path: "/api/best/coca-cola?usd=5",
    expect: (body) => (body?.best ? null : "best is null"),
    show: (body) =>
      `best=${body?.best?.coinId ?? null} issuer=${body?.best?.issuer} shares=${body?.best?.shares} others=${body?.others?.length}`,
  },
  {
    name: "wallet",
    path: `/api/wallet/${WALLET}`,
    expect: (body) => (body?.holdings?.length > 0 ? null : "holdings is empty"),
    show: (body) =>
      `holdings=${body?.holdings?.length} symbols=${body?.holdings?.map?.((h: any) => h?.symbol).join(",")} totalUsd=${body?.totalUsd}`,
  },
];

/**
 * Lists what is wrong with one reply, or returns an empty list when the reply passes.
 * Every route of the smoke run returns CoinGecko data, so every reply needs status 200, `Cache-Control: no-store`
 * and `attribution: "Data by CoinGecko API"`. The attribution text is written out here on purpose: it checks the wire format
 * and not the constant of the server. A status other than 200 ends the check, and the error code of the body is named
 * only when it looks like one. The Cache-Control value is never put in a message.
 */
export function judge(check: Check, reply: Reply): string[] {
  if (reply.status !== 200) {
    const code = reply.body?.error?.code;
    return [`status is ${reply.status}${typeof code === "string" && ERROR_CODE.test(code) ? ` (${code})` : ""}, not 200`];
  }
  const failures: string[] = [];
  if (reply.cacheControl !== "no-store") failures.push("cache-control is not no-store");
  if (reply.body?.attribution !== ATTRIBUTION) failures.push(`attribution is not "${ATTRIBUTION}"`);
  const wrong = check.expect(reply.body);
  if (wrong !== null) failures.push(wrong);
  return failures;
}

async function fetchReply(url: string, doFetch: typeof fetch): Promise<Reply> {
  const res = await doFetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  return { status: res.status, cacheControl: res.headers.get("cache-control"), body: await res.json().catch(() => null) };
}

export type MainDeps = { baseUrl?: string; fetch?: typeof fetch; log?: (line: string) => void };

/**
 * Calls the running server at `BASE_URL` (default http://localhost:3000), one route after another, and prints one line per check:
 * PASS or FAIL, the name, the status and the key fields, then one indented line per broken rule.
 * It reads no other variable, sends only GET requests, never prints `BASE_URL` or a header value, and sends no swap request.
 * Returns 1 when any check fails or any request cannot be sent, else 0.
 * `deps` replaces the base URL, the fetch function and the output, so a test needs no server and no environment.
 */
export async function main(deps: MainDeps = {}): Promise<number> {
  const base = (deps.baseUrl ?? (process.env.BASE_URL || DEFAULT_BASE_URL)).replace(/\/+$/, "");
  const doFetch = deps.fetch ?? fetch;
  const log = deps.log ?? console.log;
  let failed = 0;
  for (const check of CHECKS) {
    let reply: Reply;
    try {
      reply = await fetchReply(`${base}${check.path}`, doFetch);
    } catch {
      log(`FAIL ${check.name}: the request failed or timed out`);
      failed++;
      continue;
    }
    const failures = judge(check, reply);
    const fields = reply.status === 200 ? ` ${check.show(reply.body)}` : "";
    log(`${failures.length === 0 ? "PASS" : "FAIL"} ${check.name} ${reply.status}${fields}`);
    for (const failure of failures) log(`  - ${failure}`);
    if (failures.length > 0) failed++;
  }
  log(`smoke: ${CHECKS.length - failed}/${CHECKS.length} passed`);
  return failed === 0 ? 0 : 1;
}

/**
 * Decides what to do at load time. `import.meta.main` is true for the entry file and false for an import, from Node 24.2 on.
 * An older Node leaves it undefined, and then a silent skip would look like a pass, so the file that Node started as the program
 * gets "unsupported" and every other file gets "skip". The two paths are real paths.
 */
export function launchState(mainFlag: boolean | undefined, entry: string | undefined, self: string): "run" | "skip" | "unsupported" {
  if (mainFlag !== undefined) return mainFlag ? "run" : "skip";
  return entry === self ? "unsupported" : "skip";
}

function realPath(path: string | undefined): string | undefined {
  try {
    return path === undefined ? undefined : realpathSync.native(path);
  } catch {
    return undefined;
  }
}

const meta = import.meta as ImportMeta & { main?: boolean };
const state = launchState(meta.main, realPath(process.argv[1]), realPath(fileURLToPath(meta.url)) ?? "");
if (state === "unsupported") {
  console.error("smoke: needs Node 24.2 or later, because import.meta.main is missing");
  process.exitCode = 1;
} else if (state === "run") {
  process.exitCode = await main();
}
